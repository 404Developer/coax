// Plays a channel without the TV's own player, which only does one at a time:
// a worker decodes and draws it, and the sound is laid out here.

import { StreamFailure, type OpenedStream } from '../engine/types'
import { Cushion, Silence } from './cushion'
import { Held } from './element'
import type { Layout, Media, MediaEvents, Stats, Still } from './manager'
import { explained, type Classify } from './mse'
import SoftWorker from './soft.worker?worker&inline'
import type { Clock, Order, Report } from './soft.worker'

/** A picture that hasn't moved for this long means the stream died quietly. */
const STALL_MS = 15000

export const canDecode = () => typeof VideoDecoder !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof AudioDecoder !== 'undefined'

const now = () => performance.timeOrigin + performance.now()

/** Shared, because a device only has so many. */
let speakers: AudioContext | null = null

export class SoftMedia implements Media {
  /** Answers to the same questions as a <video>. */
  readonly canvas = Object.assign(document.createElement('canvas'), {
    currentTime: 0, videoWidth: 0, videoHeight: 0, muted: true, volume: 0,
    getVideoPlaybackQuality: () => ({ totalVideoFrames: this.drawn, droppedVideoFrames: this.dropped }),
  })
  private worker = new SoftWorker()
  private watcher = new ResizeObserver(() => this.order({ width: Math.round(this.canvas.clientWidth * devicePixelRatio) }))
  private closed = false
  private paused = false
  private audible = false
  private drawn = 0
  private dropped = 0
  private lastMove = Date.now()
  private headStart = 3
  private ticks = 0
  private clock: Clock = { pts: 0, at: 0, going: false }
  private gain: GainNode | null = null
  private laid = new Set<AudioBufferSourceNode>()
  private turn = -1
  private ends = 0
  private ahead = 0
  private held = false
  private cushion: Cushion
  private silence = new Silence()

  constructor(private stream: OpenedStream, private events: MediaEvents, private classify: Classify) {
    this.cushion = new Cushion(stream.channel)
    this.canvas.className = 'media'
    this.worker.onmessage = ({ data }: MessageEvent<Report>) => { if (!this.closed) this.hear(data) }
    this.worker.onerror = () => this.fail(new StreamFailure('server', 'The stream was interrupted.'))
    if (stream.kind !== 'ts') {
      setTimeout(() => this.refuse('it arrives in pieces (HLS)'))
      return
    }
    const canvas = this.canvas.transferControlToOffscreen()
    this.order({ open: stream.url, canvas, reserve: this.cushion.size }, [canvas])
    this.watcher.observe(this.canvas)
  }

  private order(order: Order, move: Transferable[] = []) { this.worker.postMessage(order, move) }

  private fail(failure: StreamFailure) { if (!this.closed) this.events.failed(failure) }

  private refuse(detail: string) { this.fail(new StreamFailure('format', "This device can't play the channel's video format.", detail)) }

  private hear(report: Report) {
    if ('sound' in report) return this.lay(report)
    if ('clock' in report) {
      const { clock } = this
      this.clock = report.clock
      // What was laid out for another time would be heard at the wrong one.
      if (!report.clock.going || Math.abs(clock.pts - clock.at / 1000 - (report.clock.pts - report.clock.at / 1000)) > 0.06) this.hush()
    } else if ('first' in report) {
      this.lastMove = Date.now()
      this.events.playing()
    } else if ('ranDry' in report) {
      this.cushion.dry()
      this.order({ reserve: this.cushion.size })
    } else if ('silent' in report) this.events.state({ silent: report.silent })
    else if ('broken' in report) this.refuse(report.broken)
    else if ('ended' in report) this.fail(new StreamFailure('server', 'The stream was interrupted.'))
    else if ('status' in report) void this.trouble(report.status)
    else this.progress(report)
  }

  private async trouble(status: number) {
    this.fail(await explained(this.classify, this.stream, status))
  }

  private progress({ pts, newest, drawn, dropped, width, height, dry }: Extract<Report, { drawn: number }>) {
    if (drawn !== this.drawn || this.paused) this.lastMove = Date.now()
    else if (drawn && Date.now() - this.lastMove > STALL_MS) return this.fail(new StreamFailure('server', 'The stream stopped sending video.'))
    Object.assign(this, { drawn, dropped })
    Object.assign(this.canvas, { currentTime: pts, videoWidth: width, videoHeight: height })
    this.ahead = Math.max(0, newest - pts)
    this.cushion.silence(this.silence.ended(newest, Date.now()))
    if (!drawn) return
    // Sources send a burst first; that head start isn't the viewer lagging.
    if (++this.ticks < 12 && !this.paused) this.headStart = Math.max(this.headStart, newest - pts)
    this.events.state({ behind: Math.max(0, Math.round(newest - pts - this.headStart)), rewindable: 0, buffering: dry && !this.paused, paused: this.paused, soundOnly: false })
  }

  // ---- sound -----------------------------------------------------------------

  private lay({ sound, rate, pts, turn }: Extract<Report, { sound: Float32Array[] }>) {
    if (turn < this.turn || !this.audible || !this.clock.going || !speakers || !this.gain) return
    this.turn = turn
    const buffer = speakers.createBuffer(sound.length, sound[0].length, rate)
    sound.forEach((plane, i) => buffer.copyToChannel(plane as Float32Array<ArrayBuffer>, i))
    const ahead = pts - (this.clock.pts + (now() - this.clock.at) / 1000)
    let when = speakers.currentTime + ahead - (speakers.outputLatency || 0)
    // Pieces follow on from each other without a seam, unless they really are apart.
    if (Math.abs(when - this.ends) < 0.05) when = this.ends
    if (when < speakers.currentTime) return
    const node = speakers.createBufferSource()
    node.buffer = buffer
    node.connect(this.gain)
    node.onended = () => this.laid.delete(node)
    node.start(when)
    this.laid.add(node)
    this.ends = when + buffer.duration
  }

  private hush() {
    this.laid.forEach((node) => { node.onended = null; node.stop(); node.disconnect() })
    this.laid.clear()
    this.ends = 0
  }

  sound(volume: number, muted: boolean) {
    this.audible = !muted && volume > 0
    Object.assign(this.canvas, { volume, muted })
    if (this.audible) {
      speakers ??= new AudioContext()
      if (!this.gain) { this.gain = speakers.createGain(); this.gain.connect(speakers.destination) }
      this.gain.gain.value = volume
      this.wake()
    } else this.hush()
    this.order({ audible: this.audible })
  }

  /** Some engines only allow sound once the viewer has pressed something. */
  private wake = () => {
    if (!speakers || speakers.state === 'running') return
    void speakers.resume().catch(() => {})
    const events = ['keydown', 'pointerdown']
    const pressed = () => {
      events.forEach((name) => window.removeEventListener(name, pressed))
      void speakers?.resume().catch(() => {})
    }
    events.forEach((name) => window.addEventListener(name, pressed))
  }

  // ---- for the panel, and while reconnecting ---------------------------------

  stats(): Stats {
    const { videoWidth: width, videoHeight: height } = this.canvas
    return { player: "Coax's own player", width, height, pictures: this.drawn + this.dropped, dropped: this.dropped, ahead: this.ahead, cushion: this.cushion.size }
  }

  /** The canvas keeps what was drawn last. */
  still(): Still | null {
    this.held = this.drawn > 0
    return this.held ? new Held(this.canvas) : null
  }

  // ---- controls --------------------------------------------------------------

  attach(host: HTMLElement, layout: Layout) {
    this.canvas.classList.toggle('media--cover', layout === 'cover' || layout === 'tile')
    if (this.canvas.parentElement !== host) host.prepend(this.canvas)
  }

  play() {
    this.paused = false
    this.order({ paused: false })
    this.events.state({ paused: false })
  }

  pause() {
    this.paused = true
    this.hush()
    this.order({ paused: true })
    this.events.state({ paused: true })
  }

  /** What has been shown is gone, so there is only forwards. */
  seek(seconds: number) { if (seconds > 0) this.live() }

  live() {
    this.order({ live: true })
    this.play()
  }

  select() {}

  close() {
    this.closed = true
    this.hush()
    this.gain?.disconnect()
    this.watcher.disconnect()
    this.worker.terminate()
    if (!this.held) this.canvas.remove()
  }
}
