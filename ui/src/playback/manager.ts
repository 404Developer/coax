// Up to eight channels on screen and at most one preview, whatever the interface
// asks for. One of the channels is in front: it is heard, and controls act on it.

import { StreamFailure, type Engine, type Facts, type OpenedStream } from '../engine/types'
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
 * `tile` is a part of that screen, `under` fills `host` with interface drawn on
 * top, `over` floats above the page. Players that are page elements treat them
 * alike; Android has to layer views.
 */
export type Layout = 'cover' | 'tile' | 'under' | 'over'

/** For the information panel. What a player doesn't know, it leaves out. */
export interface Stats {
  player: string
  width?: number
  height?: number
  /** Pictures since the start, and how many of them came too late to be shown. */
  pictures?: number
  dropped?: number
  /** Seconds in hand, and how many it is after since the channel ran dry. */
  ahead?: number
  cushion?: number
  formats?: string
  /** An interlaced channel is drawn without its comb. */
  smoothed?: boolean
  /** The screen's own rate, where that follows the channel. */
  screen?: number
  /** Times it joined its source again by itself, where the player sees to that. */
  joins?: number
}

export interface Info extends Stats, Partial<Facts> {
  reconnects: number
  /** Times it ran dry. */
  dries: number
}

/** A channel's last picture, shown while the channel is fetched again. */
export interface Still {
  attach(host: HTMLElement, layout: Layout): void
  close(): void
}

/** One playing stream on some platform's player. */
export interface Media {
  attach(host: HTMLElement, layout: Layout): void
  sound(volume: number, muted: boolean): void
  play(): void
  pause(): void
  seek(seconds: number): void
  live(): void
  select(kind: 'audio' | 'subtitles', id: string | null): void
  stats?(): Stats
  /** Leaves its last picture behind when it closes, which comes next. */
  still?(): Still | null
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
  /** Channels to offer side by side, where that may work beyond `decoders`. Previews keep to those. */
  together?: number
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
  /** It has been gone for a while, and is still being tried. */
  away: boolean
  converted?: string
  why?: string
}

/** One channel on screen. */
export interface TileState extends MainState { id: number }

export interface PreviewState {
  channel: string | null
  playing: boolean
  /** Why the focused channel isn't previewing. */
  refusal: Refusal | 'failed' | null
}

/** Which link and player to use; kept while reconnecting. */
interface How { convert?: boolean; reason?: string; attempt?: number; first?: number; spare?: boolean; refused?: boolean }

interface Place { el: HTMLElement; layout: Layout }

interface Session {
  target: Target
  role: Role
  /** Where it plays; previews have none. */
  slot: Slot | null
  lease: number
  events: MediaEvents
  stream: OpenedStream | null
  media: Media | null
  abort: AbortController
  opening: Promise<void>
  timer?: ReturnType<typeof setTimeout>
  /** Set once the session is ending; settles when its connection is free. */
  closed: Promise<void> | null
  /** Times its source was joined again below the player, as last heard. */
  joins: number
}

/** Pauses before each new try. A channel that never started gets the first
 *  four; one that was on gets the last one again and again until it is back. */
const RETRIES = [1000, 2500, 5000, 10000, 20000, 30000, 60000]
const FIRST_TRIES = 4
/** Playing for this long makes the next break a new one. */
const SETTLED = 15000
/** A still picture is taken down after this, for the sake of the screen. */
const HOLD = 30000
const START_TIMEOUT = { main: 20000, tile: 20000, preview: 9000 }
const ATTEMPTS = 4
export const MAX_TILES = 8
const PREVIEW_PAUSE = 5 * 60 * 1000
const FAILED_PREVIEW_MEMORY = 60 * 1000

const quiet: MediaState = { paused: false, buffering: true, soundOnly: false, silent: false, behind: 0, rewindable: 0, audio: [], subtitles: [] }

const idle: MainState = { phase: 'idle', channel: null, error: null, away: false, converted: undefined, why: undefined, ...quiet }

/** A place on screen that plays one channel after another. */
class Slot {
  state: MainState = idle
  session: Session | null = null
  target: Target | null = null
  host: Place | null = null
  /** Raised whenever the slot moves on, so that late answers are ignored. */
  ticket = 0
  /** Whether the channel has been on, so that it is worth waiting for. */
  played = false
  reconnects = 0
  dries = 0
  private still: Still | null = null
  private down?: ReturnType<typeof setTimeout>
  /** Cuts short the pause before the next try. */
  hurry: (() => void) | null = null
  constructor(readonly id: number) {}

  /** Another channel, or the same one from the start. */
  clear() {
    this.played = false
    this.reconnects = this.dries = 0
    this.letGo()
  }

  /** Keeps the last picture of a player that is about to close. */
  hold(media: Media | null) {
    const still = media?.still?.()
    if (!still) return
    this.letGo()
    this.still = still
    this.down = setTimeout(() => this.letGo(), HOLD)
    if (this.host) this.show(this.host)
  }

  show({ el, layout }: Place) { if (el.isConnected !== false) this.still?.attach(el, layout) }

  letGo() {
    clearTimeout(this.down)
    this.still?.close()
    this.still = null
  }

  pause(ms: number) {
    return new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); this.hurry = null; resolve() }
      const timer = setTimeout(done, ms)
      this.hurry = done
    })
  }
}

export class PlaybackManager {
  preview: PreviewState = { channel: null, playing: false, refusal: null }
  onchange: () => void = () => {}
  /** Called once when a source starts refusing previews. */
  onlimit: (source: string) => void = () => {}
  /** Whether previews may be heard while nothing else plays. */
  previewSound = true
  /** Channels this device can show at once. */
  readonly capacity: number

  private slots: Slot[] = [new Slot(1)]
  private front = this.slots[0]
  private nextSlot = 2
  private previewSession: Session | null = null
  private previewTicket = 0
  private previewHost: Place | null = null
  private volume = 1
  private muted = false
  private failedPreviews = new Map<string, number>()
  /** Where to start among each source's links and players. */
  private first = new Map<string, number>()

  constructor(private engine: Pick<Engine, 'open' | 'close'>, private backend: Backend, private ledger: ConnectionLedger) {
    this.capacity = Math.min(MAX_TILES, backend.together ?? backend.decoders)
  }

  /** The channel in front. */
  get main(): MainState { return this.front.state }
  get frontId() { return this.front.id }
  get tiles(): TileState[] { return this.slots.map((slot) => ({ ...slot.state, id: slot.id })) }

  // ---- channels on screen ----------------------------------------------------

  /** Plays a channel in front, in place of the one that was there. */
  async play(target: Target) {
    const elsewhere = this.slots.find((s) => s !== this.front && s.state.channel === target.id)
    if (elsewhere) this.focus(elsewhere.id)
    const slot = this.front
    if (slot.state.channel === target.id && (slot.state.phase === 'playing' || slot.state.phase === 'opening')) return
    const ticket = ++slot.ticket
    const live = this.previewSession
    if (live && live.target.id === target.id && this.preview.playing && !live.closed) {
      // The preview already shows this channel: keep its connection and go big.
      this.previewSession = null
      this.previewTicket++
      this.preview = { channel: null, playing: false, refusal: null }
      const old = slot.session
      slot.clear()
      slot.played = true
      slot.session = live
      slot.target = target
      live.role = 'main'
      live.slot = slot
      live.events = this.slotEvents(live, slot, ticket, 0)
      this.ledger.promote(live.lease)
      this.setSlot(slot, { ...idle, phase: 'playing', channel: target.id, buffering: false, converted: live.stream?.converted, why: live.stream?.why })
      this.soundAll()
      this.show(slot)
      if (old) await this.end(old)
      return
    }
    slot.clear()
    this.setSlot(slot, { ...idle, phase: 'opening', channel: target.id })
    // What was asked for comes first: its room is made before it asks for any.
    await Promise.all([this.stopPreview(), this.endSlot(slot)])
    await this.start(slot, target, ticket, 0, {})
  }

  /** The device is back on the network: whatever was waiting for that goes at once. */
  online() {
    for (const slot of this.slots) {
      slot.hurry?.()
      if (slot.state.phase !== 'failed' || slot.state.error?.kind !== 'offline' || !slot.target) continue
      this.setSlot(slot, { phase: 'opening', buffering: true, error: null })
      void this.start(slot, slot.target, ++slot.ticket, 0, {})
    }
  }

  /** What there is to tell about the channel in front. */
  async info(): Promise<Info | null> {
    const { session, reconnects, dries } = this.front
    const stats = session?.media?.stats?.()
    if (!stats) return null
    const facts = await session!.stream?.facts?.().catch(() => null)
    // Those of a player that has gone are counted on in the slot.
    session!.joins = Math.max(session!.joins, facts?.joins ?? stats.joins ?? 0)
    return { ...stats, ...facts, formats: facts?.formats || stats.formats, reconnects: reconnects + session!.joins, dries }
  }

  retry() {
    const { target } = this.front
    if (!target || !this.front.state.channel) return
    this.front.state = { ...this.front.state, phase: 'idle' }
    return this.play(target)
  }

  /** Shows exactly these channels. Those already on screen keep their streams. */
  async arrange(targets: Target[], front?: string) {
    const wanted = targets.slice(0, this.capacity)
    if (!wanted.length) return this.stop()
    const kept = this.slots.filter((s) => s.state.phase !== 'failed' && wanted.some((t) => t.id === s.state.channel))
    const dropped = this.slots.filter((s) => !kept.includes(s))
    const added: Slot[] = []
    this.slots = wanted.map((target) => {
      const same = kept.find((s) => s.state.channel === target.id)
      if (same) return same
      const slot = new Slot(this.nextSlot++)
      slot.target = target
      slot.state = { ...idle, phase: 'opening', channel: target.id }
      added.push(slot)
      return slot
    })
    this.front = this.slots.find((s) => s.state.channel === front) ?? (this.slots.includes(this.front) ? this.front : this.slots[0])
    dropped.forEach((slot) => slot.ticket++)
    this.soundAll()
    this.onchange()
    const tickets = added.map((slot) => ++slot.ticket)
    await Promise.all([this.stopPreview(), ...dropped.map((slot) => this.endSlot(slot))])
    await Promise.all(added.map((slot, i) => this.start(slot, slot.target!, tickets[i], 0, {})))
  }

  /** Brings a channel to the front: it is the one that is heard. */
  focus(id: number) {
    const slot = this.slots.find((s) => s.id === id)
    if (!slot || slot === this.front) return
    this.front = slot
    this.soundAll()
    this.onchange()
  }

  private async start(slot: Slot, target: Target, ticket: number, tries: number, how: How) {
    const stale = () => ticket !== slot.ticket
    if (stale()) return
    slot.target = target
    const lease = await this.ledger.take(target.provider, this.slots.length > 1 ? 'tile' : 'main')
    if (stale()) return void (lease !== null && this.ledger.release(lease))
    if (lease === null) {
      const max = this.ledger.max(target.provider)
      const ours = this.slots.filter((s) => s !== slot && s.session?.target.provider === target.provider).length
      return this.failSlot(slot, new StreamFailure('limit', max > 0 && ours >= max
        ? `This source allows ${max} ${max === 1 ? 'stream' : 'streams'} at once, and ${max === 1 ? 'it is' : 'they are'} already on screen.`
        : 'All connections on this source are in use. Another device may be watching.'))
    }
    const session = this.session(target, this.slots.length > 1 ? 'tile' : 'main', lease, slot)
    session.events = this.slotEvents(session, slot, ticket, tries, how)
    slot.session = session
    await this.connect(session, how)
  }

  private slotEvents(session: Session, slot: Slot, ticket: number, tries: number, how: How = {}): MediaEvents {
    let attempts = tries
    let since = 0
    const current = () => ticket === slot.ticket && slot.session === session && !session.closed
    return {
      playing: () => {
        if (!current()) return
        if (!since && tries) slot.reconnects++
        since ||= Date.now()
        slot.played = true
        slot.letGo()
        this.setSlot(slot, { phase: 'playing', buffering: false, error: null, away: false })
      },
      state: (state) => {
        if (!current()) return
        if (state.buffering && !slot.state.buffering && slot.state.phase === 'playing' && !slot.state.paused) slot.dries++
        this.setSlot(slot, state)
      },
      failed: async (error) => {
        if (!current()) return
        const { target } = session
        if (since && Date.now() - since > SETTLED) attempts = 0
        if (since) slot.hold(session.media)
        slot.reconnects += session.joins
        const wait = this.end(session)
        slot.session = null
        // The other form of the link was only worth a try.
        if (how.spare && (error.kind === 'format' || error.kind === 'missing')) error = new StreamFailure('server', error.message)
        if (error.kind === 'format') {
          // Try the next link, then conversion, before giving up.
          const attempt = (how.attempt ?? 0) + 1
          await wait
          if (this.backend.converts && !how.convert) return this.start(slot, target, ticket, attempts, { convert: true, reason: error.detail })
          if (!this.backend.converts && attempt < ATTEMPTS) return this.start(slot, target, ticket, attempts, { ...how, attempt })
          return ticket === slot.ticket ? this.failSlot(slot, error) : undefined
        }
        // An account that is told no again and again gets locked, so that is asked
        // once more at most. The source may still count the stream that broke off.
        const refused = error.kind === 'limit'
        const again = error.kind === 'server' || error.kind === 'offline' || (error.kind === 'missing' && slot.played) || (refused && !how.refused)
        if (!again || (attempts >= FIRST_TRIES && !slot.played)) {
          await wait
          return ticket === slot.ticket ? this.failSlot(slot, error) : undefined
        }
        this.setSlot(slot, { phase: 'retrying', buffering: true, away: attempts >= FIRST_TRIES })
        await Promise.all([wait, slot.pause(refused ? 3000 : RETRIES[Math.min(attempts, RETRIES.length - 1)])])
        // Every other time, from the third on, another form of the link.
        const spare = slot.played && attempts >= 2 && attempts % 2 === 0
        await this.start(slot, target, ticket, attempts + 1, { ...how, spare, refused: refused || (how.refused && !since) })
      },
    }
  }

  private failSlot(slot: Slot, error: StreamFailure) {
    slot.letGo()
    // Every player was tried, beside a channel that has the device's one sure decoder.
    if (error.kind === 'format' && this.slots.length > this.backend.decoders) error = new StreamFailure('format', "This device couldn't show another channel at the same time.", error.detail)
    this.setSlot(slot, { phase: 'failed', buffering: false, error: { kind: error.kind, message: error.message } })
  }

  /** Stops everything that is on screen. */
  async stop() {
    const all = this.slots
    this.slots = [this.front]
    all.forEach((slot) => slot.ticket++)
    this.setSlot(this.front, idle)
    await Promise.all(all.map((slot) => this.endSlot(slot)))
  }

  private async endSlot(slot: Slot) {
    const { session } = slot
    slot.session = null
    slot.clear()
    if (session) await this.end(session)
  }

  /** Attaches to the slot's place on screen, unless that has gone. */
  private show(slot: Slot) {
    if (slot.host && slot.host.el.isConnected !== false) slot.session?.media?.attach(slot.host.el, slot.host.layout)
  }

  attach(id: number, el: HTMLElement, layout: Layout) {
    const slot = this.slots.find((s) => s.id === id)
    if (!slot) return
    slot.host = { el, layout }
    slot.session?.media?.attach(el, layout)
    slot.show(slot.host)
  }

  sound(volume: number, muted: boolean) {
    this.volume = volume
    this.muted = muted
    this.soundAll()
  }

  /** One thing is heard at a time. What falls silent goes first, so a TV's audio is free for the next. */
  private soundAll() {
    const busy = this.slots.some((s) => s.state.phase !== 'idle' && s.state.phase !== 'failed')
    const all = this.slots.map((s) => ({ media: s.session?.media, silent: this.muted || s !== this.front }))
    all.push({ media: this.previewSession?.media, silent: this.muted || !this.previewSound || busy })
    for (const wanted of [true, false]) {
      for (const { media, silent } of all) if (silent === wanted) media?.sound(silent ? 0 : this.volume, silent)
    }
  }

  control(use: (media: Media) => void) {
    const media = this.front.session?.media
    if (media) use(media)
  }

  private setSlot(slot: Slot, change: Partial<MainState>) {
    const before = slot.state.phase
    slot.state = { ...slot.state, ...change }
    // A preview gets its voice back once nothing else plays.
    if (slot.state.phase !== before && this.previewSession?.media) this.soundAll()
    this.onchange()
  }

  // ---- preview -------------------------------------------------------------

  /** Shows a preview in `host`, replacing any other preview. */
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
    // It is already on screen; a second stream adds nothing.
    if (this.slots.some((s) => s.state.channel === target.id && s.state.phase !== 'failed')) return
    const failedAt = this.failedPreviews.get(target.id) ?? 0
    if (Date.now() - failedAt < FAILED_PREVIEW_MEMORY) return this.setPreview({ refusal: 'failed' })
    await this.openPreview(target, ticket, 0)
  }

  private async openPreview(target: Target, ticket: number, attempt: number): Promise<void> {
    const stale = () => ticket !== this.previewTicket
    const refusal = this.slots.some((s) => s.state.phase === 'opening') ? 'busy' : this.ledger.refusal(target.provider)
    if (refusal) return this.setPreview({ refusal })
    const lease = await this.ledger.take(target.provider, 'preview')
    if (lease === null) return this.setPreview({ refusal: 'busy' })
    if (stale()) return void this.ledger.release(lease)
    const session = this.session(target, 'preview', lease, null)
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

  private session(target: Target, role: Role, lease: number, slot: Slot | null): Session {
    const events = null as unknown as MediaEvents
    return { target, role, slot, lease, events, stream: null, media: null, abort: new AbortController(), opening: Promise.resolve(), closed: null, joins: 0 }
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
    const { refused: _, ...options } = how
    session.opening = this.engine.open(target.id, { ...options, othersOpen }, session.abort.signal).then((stream) => { session.stream = Object.assign(stream, { channel: target.id }) })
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
    if (session.slot && stream.converted) this.setSlot(session.slot, { converted: stream.converted, why: stream.why })
    this.soundAll()
    if (session.slot) this.show(session.slot)
    else if (this.previewHost) session.media.attach(this.previewHost.el, this.previewHost.layout)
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
