// Pairing: a computer finds the TV, the TV shows a code, the viewer types it on
// the computer, and its sources arrive here. The messages are described in
// apps/desktop/src/pair.rs, the protection in crates/coax-core/src/pair.rs.

// ---- on the computer -------------------------------------------------------

export interface Tv { id: string; name: string; address: string }

export class PairProblem extends Error {
  /** The code was wrong, and the TV shows another one. */
  wrong: boolean
  constructor(message: string, wrong = false) {
    super(message)
    this.wrong = wrong
  }
}

/** Finds TVs and hands them this computer's sources. */
export interface TvFinder {
  /** Looks until `stop`. `ended` means that TV hung up by itself. */
  search(found: (tv: Tv) => void, ended: (id: string) => void): Promise<void>
  /** Resolves once the TV shows a code. */
  connect(id: string): Promise<void>
  /** Resolves with the names of the sources the TV has taken. */
  send(code: string): Promise<string[]>
  stop(): void
}

// ---- on the TV -------------------------------------------------------------

export interface CallerEvent { type: 'line' | 'close'; id: number; line?: string }

/** How the TV's own shell carries lines to and from computers that call. */
export interface CallerLine {
  listen(on: (event: CallerEvent) => void): void
  rest(): void
  send(id: number, line: string): void
  /** Hangs up, after anything already sent. */
  close(id: number): void
}

export interface Code { computer: string; code: string; wrong: boolean }
export interface Arrival { id: string; name: string; playlistChanged: boolean; guideChanged: boolean }

type Core = <T>(method: string, params?: object) => Promise<T>

const MOST_WRONG = 5
const LOCKED_MS = 10 * 60_000
const CODE_MS = 5 * 60_000

/** The TV's side of a conversation. One computer at a time. */
export class PairDesk {
  /** What to show, or null. */
  oncode: (code: Code | null) => void = () => {}
  onarrival: (sources: Arrival[], computer: string) => void = () => {}

  private caller: number | null = null
  private computer = ''
  private offered = false
  private wrong = 0
  private lockedUntil = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Lines are answered one after another. */
  private queue: Promise<void> = Promise.resolve()

  constructor(private line: CallerLine, private core: Core) {}

  start() {
    this.line.listen((event) => { this.queue = this.queue.then(() => this.receive(event)).catch(() => this.hangUp(event.id)) })
  }

  stop() {
    this.line.rest()
    this.forget()
  }

  /** The viewer doesn't want this. */
  dismiss() {
    if (this.caller !== null) this.hangUp(this.caller)
  }

  private async receive({ type, id, line }: CallerEvent) {
    if (type === 'close') {
      if (id === this.caller) this.forget()
      return
    }
    const said = JSON.parse(line ?? '') as { hello?: number; name?: string; answer?: string; sealed?: string }
    if (said.hello) return this.greet(id, said.name)
    if (id !== this.caller || !this.offered) return this.hangUp(id)
    this.offered = false
    const taken = await this.core<{ sources: Arrival[]; reply: string } | null>('pair.accept', { message: said.answer, sealed: said.sealed })
    // Hung up, or the viewer said no, while that was being worked out.
    const still = this.caller === id
    if (taken) {
      this.wrong = 0
      this.line.send(id, JSON.stringify({ done: taken.reply }))
      const computer = this.computer
      this.hangUp(id)
      if (taken.sources.length) this.onarrival(taken.sources, computer)
    } else if (++this.wrong >= MOST_WRONG) {
      this.lockedUntil = Date.now() + LOCKED_MS
      this.wrong = 0
      this.refuse(id, 'locked')
    } else if (still) {
      await this.offer(id, true)
    }
  }

  private async greet(id: number, name: unknown) {
    if (Date.now() < this.lockedUntil) return this.refuse(id, 'locked')
    if (this.caller !== null) return this.refuse(id, 'busy')
    this.caller = id
    this.computer = (typeof name === 'string' && name.trim().slice(0, 40)) || 'A computer'
    this.timer = setTimeout(() => this.hangUp(id), CODE_MS)
    await this.offer(id, false)
  }

  private async offer(id: number, wrong: boolean) {
    const random = Array.from(crypto.getRandomValues(new Uint8Array(72)), (b) => (b < 16 ? '0' : '') + b.toString(16)).join('')
    const { code, message } = await this.core<{ code: string; message: string }>('pair.offer', { random })
    if (this.caller !== id) return
    this.offered = true
    this.oncode({ computer: this.computer, code, wrong })
    this.line.send(id, JSON.stringify({ offer: message, wrong }))
  }

  private refuse(id: number, why: 'busy' | 'locked') {
    this.line.send(id, JSON.stringify({ refused: why }))
    this.hangUp(id)
  }

  private hangUp(id: number) {
    this.line.close(id)
    if (id === this.caller) this.forget()
  }

  private forget() {
    clearTimeout(this.timer)
    if (this.caller === null) return
    this.caller = null
    this.offered = false
    this.oncode(null)
  }
}
