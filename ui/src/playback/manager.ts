// One main player and at most one preview, whatever the interface asks for.

import { StreamFailure, type Engine, type OpenedStream } from '../engine/types'
import { ConnectionLedger, type Refusal, type Role } from './ledger'

export interface Track { id: string; label: string; active: boolean }

export interface MediaState {
  paused: boolean
  buffering: boolean
  /** Playing, but with nothing to look at. */
  soundOnly: boolean
  /** The device can't decode any of the channel's audio. */
  silent: boolean
  /** Seconds behind live, and how far back the buffer reaches. */
  behind: number
  rewindable: number
  audio: Track[]
  subtitles: Track[]
}

/**
 * Where the picture goes: `cover` fills the screen behind the interface,
 * `under` fills `host` with interface drawn on top, `over` floats above the page.
 * Players that are page elements treat them alike; Android has to layer views.
 */
export type Layout = 'cover' | 'under' | 'over'

/** One playing stream on some platform's player. */
export interface Media {
  attach(host: HTMLElement, layout: Layout): void
  sound(volume: number, muted: boolean): void
  play(): void
  pause(): void
  seek(seconds: number): void
  live(): void
  select(kind: 'audio' | 'subtitles', id: string | null): void
  close(): Promise<void> | void
}

export interface MediaEvents {
  playing(): void
  state(state: Partial<MediaState>): void
  failed(error: StreamFailure): void
}

export interface Backend {
  /** Videos this device can decode at once. */
  decoders: number
  /** Whether the host can convert formats the player rejects. */
  converts: boolean
  open(stream: OpenedStream, role: Role, events: MediaEvents): Media
}

export interface Target { id: string; provider: string }

export type Phase = 'idle' | 'opening' | 'playing' | 'retrying' | 'failed'

export interface MainState extends MediaState {
  phase: Phase
  channel: string | null
  error: { kind: StreamFailure['kind']; message: string } | null
  converted?: string
}

export interface PreviewState {
  channel: string | null
  playing: boolean
  /** Why the focused channel isn't previewing. */
  refusal: Refusal | 'failed' | null
}

/** Which link and player to use; kept while reconnecting. */
interface How { convert?: boolean; attempt?: number; first?: number }

interface Session {
  target: Target
  role: Role
  lease: number
  events: MediaEvents
  stream: OpenedStream | null
  media: Media | null
  abort: AbortController
  opening: Promise<void>
  timer?: ReturnType<typeof setTimeout>
  /** Set once the session is ending; settles when its connection is free. */
  closed: Promise<void> | null
}

const RETRIES = [1000, 2500, 5000, 10000]
const START_TIMEOUT = { main: 20000, preview: 9000 }
const ATTEMPTS = 4
const PREVIEW_PAUSE = 5 * 60 * 1000
const FAILED_PREVIEW_MEMORY = 60 * 1000

const quiet: MediaState = { paused: false, buffering: true, soundOnly: false, silent: false, behind: 0, rewindable: 0, audio: [], subtitles: [] }

export class PlaybackManager {
  main: MainState = { phase: 'idle', channel: null, error: null, ...quiet }
  preview: PreviewState = { channel: null, playing: false, refusal: null }
  onchange: () => void = () => {}
  /** Called once when a source starts refusing previews. */
  onlimit: (source: string) => void = () => {}

  private mainSession: Session | null = null
  private previewSession: Session | null = null
  private mainTicket = 0
  private previewTicket = 0
  private mainHost: { el: HTMLElement; layout: Layout } | null = null
  private previewHost: { el: HTMLElement; layout: Layout } | null = null
  private volume = 1
  private muted = false
  private failedPreviews = new Map<string, number>()
  /** Where to start among each source's links and players. */
  private first = new Map<string, number>()

  constructor(private engine: Pick<Engine, 'open' | 'close'>, private backend: Backend, private ledger: ConnectionLedger) {}

  // ---- main player ---------------------------------------------------------

  async play(target: Target) {
    if (this.main.channel === target.id && (this.main.phase === 'playing' || this.main.phase === 'opening')) return
    const ticket = ++this.mainTicket
    const live = this.previewSession
    if (live && live.target.id === target.id && this.preview.playing && !live.closed) {
      // The preview already shows this channel: keep its connection and go big.
      this.previewSession = null
      this.previewTicket++
      this.preview = { channel: null, playing: false, refusal: null }
      const old = this.mainSession
      this.mainSession = live
      live.role = 'main'
      live.events = this.mainEvents(live, ticket, 0)
      this.ledger.promote(live.lease)
      this.setMain({ ...quiet, phase: 'playing', channel: target.id, error: null, buffering: false, converted: live.stream?.converted })
      live.media!.sound(this.volume, this.muted)
      this.show(live.media!)
      if (old) await this.end(old)
      return
    }
    this.setMain({ ...quiet, phase: 'opening', channel: target.id, error: null, converted: undefined })
    // The main player comes first: its room is made before it asks for any.
    await Promise.all([this.stopPreview(), this.endMain()])
    await this.start(target, ticket, 0, {})
  }

  retry() {
    const { channel } = this.main
    const target = channel && this.lastTarget
    if (!target) return
    this.main.phase = 'idle'
    return this.play(target)
  }
  private lastTarget: Target | null = null

  private async start(target: Target, ticket: number, tries: number, how: How) {
    this.lastTarget = target
    const stale = () => ticket !== this.mainTicket
    if (stale()) return
    const lease = await this.ledger.take(target.provider, 'main')
    if (stale()) return void (lease !== null && this.ledger.release(lease))
    if (lease === null) {
      return this.failMain(new StreamFailure('limit', 'All connections on this source are in use. Another device may be watching.'))
    }
    const session = this.session(target, 'main', lease)
    session.events = this.mainEvents(session, ticket, tries, how)
    this.mainSession = session
    await this.connect(session, how)
  }

  private mainEvents(session: Session, ticket: number, tries: number, how: How = {}): MediaEvents {
    let attempts = tries
    const current = () => ticket === this.mainTicket && this.mainSession === session && !session.closed
    return {
      playing: () => {
        if (!current()) return
        attempts = 0
        this.setMain({ phase: 'playing', buffering: false, error: null })
      },
      state: (state) => { if (current()) this.setMain(state) },
      failed: async (error) => {
        if (!current()) return
        const { target } = session
        const wait = this.end(session)
        this.mainSession = null
        if (error.kind === 'format') {
          // Try the next link, then conversion, before giving up.
          const attempt = (how.attempt ?? 0) + 1
          await wait
          if (this.backend.converts && !how.convert) return this.start(target, ticket, attempts, { convert: true })
          if (!this.backend.converts && attempt < ATTEMPTS) return this.start(target, ticket, attempts, { ...how, attempt })
          return ticket === this.mainTicket ? this.failMain(error) : undefined
        }
        const again = error.kind === 'server' || error.kind === 'offline' || (error.kind === 'limit' && attempts === 0)
        if (!again || attempts >= RETRIES.length) {
          await wait
          return ticket === this.mainTicket ? this.failMain(error) : undefined
        }
        this.setMain({ phase: 'retrying', buffering: true })
        await Promise.all([wait, delay(error.kind === 'limit' ? 3000 : RETRIES[attempts])])
        await this.start(target, ticket, attempts + 1, how)
      },
    }
  }

  private failMain(error: StreamFailure) {
    this.setMain({ phase: 'failed', buffering: false, error: { kind: error.kind, message: error.message } })
  }

  async stop() {
    this.mainTicket++
    this.setMain({ ...quiet, phase: 'idle', channel: null, error: null })
    await this.endMain()
  }

  private async endMain() {
    const session = this.mainSession
    this.mainSession = null
    if (session) await this.end(session)
  }

  /** Attaches to the player's place on screen, unless that has gone. */
  private show(media: Media) {
    if (this.mainHost && this.mainHost.el.isConnected !== false) media.attach(this.mainHost.el, this.mainHost.layout)
  }

  attachMain(el: HTMLElement, layout: Layout) {
    this.mainHost = { el, layout }
    this.mainSession?.media?.attach(el, layout)
  }

  sound(volume: number, muted: boolean) {
    this.volume = volume
    this.muted = muted
    this.mainSession?.media?.sound(volume, muted)
  }

  control(use: (media: Media) => void) {
    if (this.mainSession?.media) use(this.mainSession.media)
  }

  private setMain(change: Partial<MainState>) {
    this.main = { ...this.main, ...change }
    this.onchange()
  }

  // ---- preview -------------------------------------------------------------

  /** Shows a silent preview in `host`, replacing any other preview. */
  async startPreview(target: Target, el: HTMLElement, layout: Layout = 'over') {
    const host = { el, layout }
    if (this.preview.channel === target.id && this.previewSession) {
      this.previewHost = host
      this.previewSession.media?.attach(el, layout)
      return
    }
    const ticket = ++this.previewTicket
    const stale = () => ticket !== this.previewTicket
    this.previewHost = host
    const old = this.previewSession
    this.previewSession = null
    this.setPreview({ channel: target.id, playing: false, refusal: null })
    if (old) await this.end(old)
    if (stale()) return
    // The main player already shows this channel; a second stream adds nothing.
    if (this.main.channel === target.id && this.main.phase !== 'failed') return
    const failedAt = this.failedPreviews.get(target.id) ?? 0
    if (Date.now() - failedAt < FAILED_PREVIEW_MEMORY) return this.setPreview({ refusal: 'failed' })
    await this.openPreview(target, ticket, 0)
  }

  private async openPreview(target: Target, ticket: number, attempt: number): Promise<void> {
    const stale = () => ticket !== this.previewTicket
    const refusal = this.main.phase === 'opening' ? 'busy' : this.ledger.refusal(target.provider)
    if (refusal) return this.setPreview({ refusal })
    const lease = await this.ledger.take(target.provider, 'preview')
    if (lease === null) return this.setPreview({ refusal: 'busy' })
    if (stale()) return void this.ledger.release(lease)
    const session = this.session(target, 'preview', lease)
    const current = () => !stale() && this.previewSession === session && !session.closed
    session.events = {
      playing: () => { if (current()) this.setPreview({ playing: true }) },
      state: () => {},
      failed: (error) => {
        if (!current()) return
        this.previewSession = null
        const closed = this.end(session)
        if (error.kind === 'format' && !this.backend.converts && attempt + 1 < ATTEMPTS) {
          return void closed.then(() => { if (!stale()) return this.openPreview(target, ticket, attempt + 1) })
        }
        this.failedPreviews.set(target.id, Date.now())
        if (error.kind === 'limit') {
          this.ledger.pausePreviews(target.provider, PREVIEW_PAUSE)
          this.onlimit(target.provider)
        }
        this.setPreview({ playing: false, refusal: error.kind === 'limit' ? 'paused' : 'failed' })
      },
    }
    this.previewSession = session
    await this.connect(session, { attempt })
  }

  async stopPreview() {
    this.previewTicket++
    const session = this.previewSession
    this.previewSession = null
    if (this.preview.channel) this.setPreview({ channel: null, playing: false, refusal: null })
    if (session) await this.end(session)
  }

  private setPreview(change: Partial<PreviewState>) {
    this.preview = { ...this.preview, ...change }
    this.onchange()
  }

  // ---- shared --------------------------------------------------------------

  private session(target: Target, role: Role, lease: number): Session {
    const events = null as unknown as MediaEvents
    return { target, role, lease, events, stream: null, media: null, abort: new AbortController(), opening: Promise.resolve(), closed: null }
  }

  private async connect(session: Session, how: How) {
    const { target } = session
    const known = this.first.get(target.provider)
    how.first ??= known ?? 0
    const events: MediaEvents = {
      playing: () => {
        clearTimeout(session.timer)
        // Start with what worked, but the preferred player wins for good once it has.
        const used = how.first! + (how.attempt ?? 0)
        if (used === 0 || known !== 0) this.first.set(target.provider, used)
        session.events.playing()
      },
      state: (state) => session.events.state(state),
      failed: (error) => { clearTimeout(session.timer); session.events.failed(error) },
    }
    session.timer = setTimeout(
      () => session.events.failed(new StreamFailure('server', "The channel didn't start in time.")),
      START_TIMEOUT[session.role],
    )
    const othersOpen = this.ledger.open(target.provider) > 1
    session.opening = this.engine.open(target.id, { ...how, othersOpen }, session.abort.signal).then((stream) => { session.stream = stream })
    try {
      await session.opening
    } catch (error) {
      if (!session.closed) events.failed(error instanceof StreamFailure ? error : new StreamFailure('server', (error as Error).message))
      return
    }
    // Ended while connecting: `end` is already waiting to close the stream.
    if (session.closed) return
    const stream = session.stream!
    session.media = this.backend.open(stream, session.role, events)
    if (session.role === 'main') {
      if (stream.converted) this.setMain({ converted: stream.converted })
      session.media.sound(this.volume, this.muted)
      this.show(session.media)
    } else {
      session.media.sound(0, true)
      if (this.previewHost) session.media.attach(this.previewHost.el, this.previewHost.layout)
    }
  }

  /**
   * Ends a session. Its connection stays counted until the stream has really
   * closed, including one that was still being opened.
   */
  private end(session: Session): Promise<void> {
    session.closed ??= (() => {
      clearTimeout(session.timer)
      session.abort.abort()
      const closed = (async () => {
        await session.opening.catch(() => {})
        await session.media?.close()
        if (session.stream) await this.engine.close(session.stream)
      })()
      return this.ledger.release(session.lease, closed)
    })()
    return session.closed
  }
}

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms))
