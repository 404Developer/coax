// Android TV: ExoPlayer in native views, driven over a small JavaScript bridge.

import { StreamFailure, type FailureKind, type OpenedStream } from '../engine/types'
import { Cushion } from './cushion'
import type { Backend, Layout, Media, MediaEvents, MediaState, Stats, Still } from './manager'
import type { Role } from './ledger'
import type { Classify } from './mse'

export interface NativeBridge {
  decoders(): number
  open(id: number, url: string, kind: string, headers: string, main: boolean): void
  place(id: number, layout: string, x: number, y: number, width: number, height: number): void
  sound(id: number, volume: number, muted: boolean): void
  play(id: number): void
  pause(id: number): void
  seek(id: number, seconds: number): void
  live(id: number): void
  select(id: number, kind: string, track: string | null): void
  close(id: number): void
  hold(id: number): void
  drop(id: number): void
  cushion(id: number, milliseconds: number): void
  match(on: boolean): void
  pairing(on: boolean): void
  giving(): void
  deviceName(): string
  pairOpen(caller: number, address: string, port: number): void
  pairSend(caller: number, line: string): void
  pairClose(caller: number): void
  update(url: string): void
  exit(): void
}

declare global {
  interface Window {
    CoaxNative?: NativeBridge
    coaxPlayerEvent?: (id: number, type: string, payload: string) => void
  }
}

const open = new Map<number, AndroidMedia>()

export class AndroidBackend implements Backend {
  converts = false
  decoders: number
  private next = 1

  constructor(private native: NativeBridge, private classify: Classify) {
    this.decoders = Math.max(1, native.decoders())
    window.coaxPlayerEvent = (id, type, payload) => open.get(id)?.receive(type, payload ? JSON.parse(payload) : {})
  }

  open(stream: OpenedStream, role: Role, events: MediaEvents): Media {
    const id = this.next++
    const media = new AndroidMedia(id, this.native, stream, events, this.classify)
    open.set(id, media)
    this.native.open(id, stream.url, stream.kind, JSON.stringify(stream.headers ?? {}), role === 'main')
    return media
  }
}

class AndroidMedia implements Media {
  private host: HTMLElement | null = null
  private layout: Layout = 'over'
  private placed = ''
  private frame = 0
  private closing: (() => void) | null = null
  private started = false
  /** Its last picture stays up after it has closed. */
  private held = false
  private cushion: Cushion
  private last: Partial<Stats> = {}
  /** The longest silence it has reported, and what the player was told to save up. */
  private quiet = 0
  private saved = 0

  constructor(
    private id: number,
    private native: NativeBridge,
    private stream: OpenedStream,
    private events: MediaEvents,
    private classify: Classify,
  ) {
    this.cushion = new Cushion(stream.channel)
  }

  receive(type: string, data: Partial<MediaState> & { status?: number; body?: string; kind?: FailureKind; message?: string; stats?: Partial<Stats> & { quiet?: number } }) {
    if (type === 'closed') return this.closing?.()
    if (this.closing) return
    if (type === 'playing') {
      this.started = true
      this.events.playing()
    } else if (type === 'state') {
      const { stats, ...state } = data
      if (stats) {
        const { quiet = 0, ...known } = stats
        this.last = known
        if (quiet > this.quiet) this.cushion.silence(this.quiet = quiet)
        this.save()
      }
      this.events.state(state)
    } else if (type === 'dry') {
      this.cushion.dry()
      this.save()
      this.events.state({ buffering: true })
    }
    else if (type === 'failed') {
      if (data.kind) this.events.failed(new StreamFailure(data.kind, data.message ?? 'The channel stopped.'))
      else void this.classify(data.status ?? 0, this.stream.othersOpen, data.body).then((failure) => this.events.failed(failure))
    }
  }

  private save() {
    const { size } = this.cushion
    if (size !== this.saved) this.native.cushion(this.id, (this.saved = size) * 1000)
  }

  attach(host: HTMLElement, layout: Layout) {
    this.host = host
    this.layout = layout
    this.placed = ''
    cancelAnimationFrame(this.frame)
    this.track()
  }

  /** Native views don't follow the page, so report the host's position. */
  private track = () => {
    if (!this.host || (this.closing && !this.held)) return
    const r = this.host.getBoundingClientRect()
    const scale = 1 / window.innerWidth
    const box = [r.left * scale, r.top * scale, r.width * scale, r.height * scale] as const
    const key = box.map((n) => n.toFixed(4)).join()
    if (key !== this.placed) {
      this.placed = key
      this.native.place(this.id, this.layout, ...box)
      if (this.layout === 'under') cutHole(this.id, r)
      else cutHole(this.id, null)
    }
    if (this.layout !== 'cover') this.frame = requestAnimationFrame(this.track)
  }

  sound(volume: number, muted: boolean) { this.native.sound(this.id, volume, muted) }
  play() { this.native.play(this.id) }
  pause() { this.native.pause(this.id) }
  seek(seconds: number) { this.native.seek(this.id, seconds) }
  live() { this.native.live(this.id) }
  select(kind: 'audio' | 'subtitles', track: string | null) { this.native.select(this.id, kind, track) }

  stats(): Stats { return { player: "Android's player", ...this.last, cushion: this.cushion.size } }

  still(): Still | null {
    this.held = this.started
    return this.held ? { attach: (host, layout) => this.attach(host, layout), close: () => this.letGo() } : null
  }

  private letGo() {
    this.held = false
    cancelAnimationFrame(this.frame)
    cutHole(this.id, null)
    this.native.drop(this.id)
  }

  close() {
    if (!this.held) {
      cancelAnimationFrame(this.frame)
      cutHole(this.id, null)
    }
    return new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); open.delete(this.id); resolve() }
      const timer = setTimeout(done, 2000)
      this.closing = done
      if (this.held) this.native.hold(this.id)
      else this.native.close(this.id)
    })
  }
}

let holeOwner = 0

/** Opens a window in the page's backdrop for a picture behind the WebView. */
function cutHole(id: number, r: DOMRect | null) {
  const backdrop = document.getElementById('backdrop')
  if (!backdrop) return
  if (!r) {
    if (holeOwner !== id) return
    holeOwner = 0
    backdrop.style.clipPath = ''
    return
  }
  holeOwner = id
  const [l, t, right, b] = [r.left, r.top, r.right, r.bottom].map((n) => `${n}px`)
  backdrop.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l} ${t}, ${right} ${t}, ${right} ${b}, ${l} ${b}, ${l} ${t})`
}
