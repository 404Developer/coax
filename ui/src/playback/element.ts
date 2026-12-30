// Shared behaviour of players built on a <video> element.

import { StreamFailure } from '../engine/types'
import type { Layout, Media, MediaEvents, Track } from './manager'

/** A picture that hasn't moved for this long means the stream died quietly. */
const STALL_MS = 15000
/** Gathering a reserve never takes longer than this once there is something to show. */
const GATHER_MS = 6000

export abstract class ElementMedia implements Media {
  readonly video = document.createElement('video')
  protected started = false
  protected closed = false
  private wantsPlay = true
  private lastTime = -1
  /** Sources send a burst first; that head start isn't the viewer lagging. */
  private headStart = 3
  private ticks = 0
  private lastMove = Date.now()
  private ticker: ReturnType<typeof setInterval>
  /** Seconds to have in hand before going on after running dry, so that a source
   *  that hiccups doesn't stop and start all the time. 0 leaves it to the browser. */
  protected reserve = 0
  /** Since when it is holding back for that. */
  private gathering = 0

  constructor(protected events: MediaEvents) {
    const v = this.video
    v.className = 'media'
    v.autoplay = true
    v.setAttribute('playsinline', '')
    v.disableRemotePlayback = true
    v.onplaying = () => this.begin()
    v.onwaiting = () => {
      events.state({ buffering: true })
      if (!this.started || !this.reserve || !this.wantsPlay || this.gathering || this.ahead() > 0.5) return
      this.gathering = Date.now()
      v.pause()
    }
    v.onpause = () => { if (!this.closed) events.state({ paused: !this.wantsPlay }) }
    v.onplay = () => events.state({ paused: false })
    v.onerror = () => {
      if (this.closed || !v.error) return
      // Before the first picture this is a format the device rejects; later on
      // it is almost always damaged data, which reconnecting fixes.
      const kind = this.started ? 'server' : 'format'
      this.fail(new StreamFailure(kind, kind === 'format' ? "This device can't play the channel's video format." : 'The stream was interrupted.', v.error.message || `media error ${v.error.code}`))
    }
    this.ticker = setInterval(() => this.tick(), 500)
  }

  protected begin() {
    this.started = true
    this.lastMove = Date.now()
    this.events.playing()
  }

  protected fail(failure: StreamFailure) {
    if (!this.closed) this.events.failed(failure)
  }

  private span() {
    const { buffered, currentTime } = this.video
    for (let i = buffered.length - 1; i >= 0; i--) {
      if (buffered.start(i) <= currentTime + 0.5) return { start: buffered.start(i), end: buffered.end(buffered.length - 1) }
    }
    return { start: currentTime, end: currentTime }
  }

  private ahead() {
    return this.span().end - this.video.currentTime
  }

  private tick() {
    const { currentTime, paused } = this.video
    if (currentTime !== this.lastTime || !this.wantsPlay) {
      this.lastTime = currentTime
      this.lastMove = Date.now()
    } else if (this.started && Date.now() - this.lastMove > STALL_MS) {
      this.lastMove = Date.now()
      return this.fail(new StreamFailure('server', 'The stream stopped sending video.'))
    }
    if (!this.started) return
    if (this.gathering && (!this.wantsPlay || this.ahead() >= this.reserve || (Date.now() - this.gathering > GATHER_MS && this.ahead() > 0.3))) this.gathering = 0
    // Moving a playing element between hosts can pause it.
    if (paused && this.wantsPlay && !this.gathering) this.run()
    const { start, end } = this.span()
    if (++this.ticks < 12 && this.wantsPlay) this.headStart = Math.max(this.headStart, end - currentTime)
    this.events.state({
      behind: Math.max(0, Math.round(end - currentTime - this.headStart)),
      rewindable: Math.max(0, Math.floor(currentTime - start)),
      buffering: (this.video.readyState < 3 || !!this.gathering) && this.wantsPlay,
      soundOnly: this.video.videoWidth === 0 && currentTime - start > 3,
      ...this.tracks(),
    })
  }

  protected tracks(): { audio?: Track[]; subtitles?: Track[] } {
    return {}
  }

  attach(host: HTMLElement, layout: Layout) {
    this.video.classList.toggle('media--cover', layout === 'cover' || layout === 'tile')
    // Same-task moves keep playback going.
    if (this.video.parentElement !== host) host.appendChild(this.video)
    if (this.wantsPlay) this.run()
  }

  sound(volume: number, muted: boolean) {
    this.video.volume = volume
    this.video.muted = muted
  }

  /** Some engines only allow sound once the viewer has pressed something: play silently until then. */
  protected run() {
    const { video } = this
    video.play().catch((error: DOMException) => {
      if (error.name !== 'NotAllowedError' || video.muted || this.closed) return
      video.muted = true
      void video.play().catch(() => {})
      const events = ['keydown', 'pointerdown']
      const heard = () => {
        events.forEach((name) => window.removeEventListener(name, heard))
        // Volume is 0 for whatever should stay silent.
        if (!this.closed && video.volume > 0) video.muted = false
      }
      events.forEach((name) => window.addEventListener(name, heard))
    })
  }

  play() {
    this.wantsPlay = true
    this.gathering = 0
    this.run()
  }

  pause() {
    this.wantsPlay = false
    this.video.pause()
    this.events.state({ paused: true })
  }

  seek(seconds: number) {
    const { start, end } = this.span()
    this.video.currentTime = Math.min(Math.max(this.video.currentTime + seconds, start + 0.5), Math.max(start, end - 1))
  }

  live() {
    this.video.currentTime = Math.max(this.video.currentTime, this.span().end - 1.5)
    this.play()
  }

  select(_kind: 'audio' | 'subtitles', _id: string | null) {}

  close() {
    this.closed = true
    clearInterval(this.ticker)
    this.video.onerror = null
    this.release()
    this.video.removeAttribute('src')
    this.video.textContent = ''
    this.video.load()
    this.video.remove()
  }

  protected abstract release(): void
}
