// Pairing: a device with sources finds another TV or computer, that one shows a
// code, the viewer types it on the first, and its sources arrive. The messages are
// described in apps/desktop/src/pair.rs, the protection in crates/coax-core/src/pair.rs.

// ---- on the device that sends ------------------------------------------------

export interface Device { id: string; name: string; address: string; computer: boolean }

export class PairProblem extends Error {
  /** The code was wrong, and the other screen shows a new one. */
  wrong: boolean
  constructor(message: string, wrong = false) {
    super(message)
    this.wrong = wrong
  }
}

/** Finds other devices and hands them this one's sources. Computers do it in Rust, TVs with `Giver`. */
export interface DeviceFinder {
  /** Looks until `stop`. `ended` means that device hung up by itself, `problem` that nothing can be found. */
  search(on: { found: (device: Device) => void; ended: (id: string) => void; problem: (message: string) => void }): Promise<void>
  /** Resolves once the device shows a code. */
  connect(id: string): Promise<void>
  /** Sends the sources with these ids. Resolves with the names of those the device has taken. */
  send(code: string, sources: string[]): Promise<string[]>
  stop(): void
}

/** How a TV's shell looks for devices and carries lines to and from them. */
export interface GivingLine {
  /** What other devices call this TV. */
  name: string
  /** Calls out and can be called, until `rest`. */
  seek(on: (event: CallerEvent) => void): void
  rest(): void
  /** Connects, and says `close` when that fails. Lines sent meanwhile follow. */
  open(id: number, address: string, port: number): void
  send(id: number, line: string): void
  close(id: number): void
}

/** The same as in apps/desktop/src/near.rs. */
const GIVING = 'coax-pair-1'
const PATIENCE_MS = 10_000
const MOST_DEVICES = 50

const GONE = 'The other device closed the connection.'
const LOST = 'Coax couldn’t reach the other device. Check that Coax is still open on it.'

type Said = Record<string, unknown>
type Seen = Parameters<DeviceFinder['search']>[0]
/** The ways to a device: an address that answered, or a connection it made itself. There can be both. */
interface Ways { at?: { address: string; port: number }; line?: number }

function read(line: string): Said | null {
  try {
    const said = JSON.parse(line) as unknown
    return said && typeof said === 'object' ? (said as Said) : null
  } catch {
    return null
  }
}
/** Anyone on the network can write these. */
const short = (text: unknown) => (typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 40) : '')

const refusal = ({ refused }: Said) =>
  refused === 'busy' ? 'Another device is already sending to that one.'
  : refused === 'locked' ? 'There were too many wrong codes. Try again in ten minutes.'
  : GONE

/** The sending side on a TV: what apps/desktop/src/pair.rs does on a computer. */
export class Giver implements DeviceFinder {
  private on: Seen | null = null
  private devices = new Map<string, Ways>()
  /** Where the connections came from that others made. */
  private from = new Map<number, string>()
  private talk: { line: number; device: string; offer: string } | null = null
  /** Whoever is waiting for the next line. */
  private hearing: { line: number; tell: (said: Said | null) => void } | null = null
  /** The shell counts up for connections others make, so these count down. */
  private next = -1

  constructor(private line: GivingLine, private core: Core) {}

  async search(on: Seen) {
    this.stop()
    this.on = on
    this.line.seek((event) => this.receive(event))
  }

  stop() {
    this.on = this.talk = null
    this.hearing?.tell(null)
    this.devices.clear()
    this.from.clear()
    this.line.rest()
  }

  async connect(id: string) {
    const { on } = this
    this.hangUp()
    const ways = this.devices.get(id)
    if (!ways) throw new PairProblem(LOST)
    let line = ways.line
    ways.line = undefined
    let first = line === undefined ? null : await this.greet(line)
    // A connection that waited may be dead by now; there may be another way.
    if (!first && ways.at && this.on === on) {
      line = this.next--
      this.line.open(line, ways.at.address, ways.at.port)
      first = await this.greet(line)
    }
    if (!first || this.on !== on) throw new PairProblem(LOST)
    if (typeof first.offer !== 'string') {
      this.line.close(line!)
      throw new PairProblem(refusal(first))
    }
    this.talk = { line: line!, device: id, offer: first.offer }
  }

  async send(code: string, sources: string[]) {
    const { talk } = this
    if (!talk) throw new PairProblem(GONE)
    try {
      this.line.send(talk.line, JSON.stringify(await this.core('pair.give', { code, offer: talk.offer, sources, random: random() })))
      const said = await this.hear(talk.line)
      if (typeof said?.offer === 'string') {
        talk.offer = said.offer
        throw new PairProblem('That isn’t the code on the other screen. It shows a new one now.', true)
      }
      if (typeof said?.done !== 'string') throw new PairProblem(said ? refusal(said) : GONE)
      const names = await this.core<string[]>('pair.given', { done: said.done })
      this.hangUp()
      return names
    } catch (problem) {
      if (!(problem as PairProblem).wrong) this.hangUp()
      throw problem
    }
  }

  private receive({ type, id, line = '' }: CallerEvent) {
    if (type === 'problem') return this.on?.problem('This TV isn’t connected to a network.')
    if (type === 'from') return void this.from.set(id, line)
    if (type === 'close') return this.closed(id)
    if (type === 'found') {
      // The shell puts the address in front of what the device said.
      const space = line.indexOf(' ')
      const said = read(line.slice(space + 1))
      const port = Number(said?.port)
      if (said?.coax === GIVING && port > 0 && port < 65536) this.learn(said, line.slice(0, space), (ways) => { ways.at = { address: line.slice(0, space), port } })
      return
    }
    const said = read(line)
    if (this.hearing?.line === id) return this.hearing.tell(said)
    if (said?.take === 1 && this.from.has(id)) return this.learn(said, this.from.get(id)!, (ways) => {
      if (ways.line !== undefined) this.line.close(ways.line)
      ways.line = id
    })
    // Nothing is due from there.
    this.line.close(id)
    this.closed(id)
  }

  private learn(said: Said, address: string, keep: (ways: Ways) => void) {
    const id = short(said.id)
    const known = this.devices.get(id)
    // With that many, something is making them up.
    if (!id || (!known && this.devices.size >= MOST_DEVICES)) return
    const ways = known ?? {}
    keep(ways)
    if (known) return
    this.devices.set(id, ways)
    const computer = said.computer === true
    this.on?.found({ id, name: short(said.name) || (computer ? 'Computer' : 'TV'), address, computer })
  }

  private closed(id: number) {
    this.from.delete(id)
    this.devices.forEach((ways) => { if (ways.line === id) ways.line = undefined })
    if (this.hearing?.line === id) return this.hearing.tell(null)
    if (this.talk?.line !== id) return
    const { device } = this.talk
    this.talk = null
    this.on?.ended(device)
  }

  private async greet(line: number) {
    this.line.send(line, JSON.stringify({ hello: 1, name: this.line.name }))
    const first = await this.hear(line)
    if (!first) this.line.close(line)
    return first
  }

  private hear(line: number) {
    return new Promise<Said | null>((resolve) => {
      const tell = (said: Said | null) => {
        clearTimeout(timer)
        if (this.hearing?.tell === tell) this.hearing = null
        resolve(said)
      }
      const timer = setTimeout(() => tell(null), PATIENCE_MS)
      this.hearing = { line, tell }
    })
  }

  private hangUp() {
    if (this.talk) this.line.close(this.talk.line)
    this.talk = null
  }
}

// ---- on the TV or computer that receives -------------------------------------

/** `from`, `found` and `problem` only come while a TV looks for devices. */
export interface CallerEvent { type: 'line' | 'close' | 'from' | 'found' | 'problem'; id: number; line?: string }

/** How the app's own shell carries lines to and from devices that call. */
export interface CallerLine {
  listen(on: (event: CallerEvent) => void): void
  rest(): void
  send(id: number, line: string): void
  /** Hangs up, after anything already sent. */
  close(id: number): void
}

/** On a computer, which only listens while the viewer asks for it. */
export interface Receiver extends CallerLine {
  /** Starts. `ask` also lets other Windows PCs find this one, which Windows asks the viewer about. */
  begin(ask: boolean, problem: (message: string) => void): Promise<Waiting>
}
/** `name` is what the other device calls this one. */
export interface Waiting { name: string; mustAsk: boolean }

export interface Code { computer: string; code: string; wrong: boolean }
export interface Arrival { id: string; name: string; playlistChanged: boolean; guideChanged: boolean }

type Core = <T>(method: string, params?: object) => Promise<T>

const random = () => Array.from(crypto.getRandomValues(new Uint8Array(72)), (b) => (b < 16 ? '0' : '') + b.toString(16)).join('')

const MOST_WRONG = 5
const LOCKED_MS = 10 * 60_000
const CODE_MS = 5 * 60_000

/** The receiving side of a conversation. One device at a time. */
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
    this.computer = (typeof name === 'string' && name.trim().slice(0, 40)) || 'Another device'
    this.timer = setTimeout(() => this.hangUp(id), CODE_MS)
    await this.offer(id, false)
  }

  private async offer(id: number, wrong: boolean) {
    const { code, message } = await this.core<{ code: string; message: string }>('pair.offer', { random: random() })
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
