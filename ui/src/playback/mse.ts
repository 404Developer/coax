// Media Source playback: raw transport streams through mpegts.js, HLS through
// hls.js. The Windows app always uses it; webOS falls back to it.

import { StreamFailure, type OpenedStream } from '../engine/types'
import { Cushion, Silence } from './cushion'
import { ElementMedia } from './element'
import type { Backend, Media, MediaEvents, Track } from './manager'
import type { Role } from './ledger'

export type Classify = (status: number, othersOpen: boolean, body?: string) => Promise<StreamFailure>

/** What went wrong, in the source's own words where the shell has kept them. */
export async function explained(classify: Classify, stream: OpenedStream, status = 0) {
  const answer = await stream.status?.().catch(() => null)
  return classify(status || answer?.status || 0, stream.othersOpen, answer?.said)
}

export class MseBackend implements Backend {
  constructor(public decoders: number, public converts: boolean, private classify: Classify) {}

  open(stream: OpenedStream, role: Role, events: MediaEvents): Media {
    return stream.kind === 'hls'
      ? new HlsMedia(stream, role, events, this.classify)
      : new TsMedia(stream, role, events, this.classify)
  }
}

const refused = (detail: string) => new StreamFailure('format', "This device can't play the channel's video format.", detail)
/** How often mpegts.js reports, in seconds. */
const REPORT = 0.6
/** Seconds of data without a picture before the format gets the blame. A source
 *  can also start slowly, so formats that are known to play get longer. */
const PATIENCE = { known: 14.4, unknown: 7.2 }

class TsMedia extends ElementMedia {
  private mpegts: import('mpegts.js').default.Player | null = null
  protected readonly player = 'Web player'

  constructor(private stream: OpenedStream, role: Role, events: MediaEvents, classify: Classify) {
    super(events)
    this.cushion = new Cushion(stream.channel)
    this.silence = new Silence()
    void this.start(stream, role, classify)
  }

  protected begin() {
    if (!this.started) void this.even(this.stream)
    super.begin()
  }

  private async start(stream: OpenedStream, role: Role, classify: Classify) {
    const { default: mpegts } = await import('mpegts.js')
    if (this.closed) return
    mpegts.LoggingControl.applyConfig({ enableAll: false, enableError: false, enableWarn: false })
    const main = role === 'main'
    const player = mpegts.createPlayer(
      { type: 'mpegts', isLive: true, url: stream.url, cors: true },
      {
        enableStashBuffer: true,
        stashInitialSize: 128 * 1024,
        lazyLoad: false,
        // Previews can be promoted, but they only need a short history.
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: main ? 150 : 40,
        autoCleanupMinBackwardDuration: main ? 120 : 20,
      },
    )
    this.mpegts = player
    player.on(mpegts.Events.ERROR, (type: string, detail: string, info: { code?: number; msg?: string }) => {
      if (type === mpegts.ErrorTypes.NETWORK_ERROR) {
        const status = detail === mpegts.ErrorDetails.NETWORK_STATUS_CODE_INVALID ? info?.code ?? 0 : 0
        void explained(classify, stream, status).then((failure) => this.fail(failure))
      } else {
        this.fail(refused([detail, info?.msg].filter(Boolean).join(', ')))
      }
    })
    // Codecs the demuxer doesn't know are skipped without an error.
    const patience = stream.known ? PATIENCE.known : PATIENCE.unknown
    let fed = 0
    player.on(mpegts.Events.STATISTICS_INFO, (info: { speed?: number }) => {
      if (!this.started && (info.speed ?? 0) > 0 && ++fed === Math.round(patience / REPORT)) this.fail(refused(`no picture after ${Math.round(patience)} seconds of data`))
    })
    player.on(mpegts.Events.LOADING_COMPLETE, () => this.fail(new StreamFailure('server', 'The stream ended.')))
    player.attachMediaElement(this.video)
    player.load()
    this.run()
  }

  protected release() {
    try {
      this.mpegts?.destroy()
    } catch {
      // Already torn down by its own error handling.
    }
    this.mpegts = null
  }
}

class HlsMedia extends ElementMedia {
  private hls: import('hls.js').default | null = null
  protected readonly player = 'Web player'

  constructor(private stream: OpenedStream, role: Role, events: MediaEvents, classify: Classify) {
    super(events)
    this.cushion = new Cushion(stream.channel)
    void this.start(stream, role, classify)
  }

  protected begin() {
    if (!this.started) void this.even(this.stream)
    super.begin()
  }

  private async start(stream: OpenedStream, role: Role, classify: Classify) {
    const { default: Hls } = await import('hls.js')
    if (this.closed) return
    const main = role === 'main'
    const hls = new Hls({
      backBufferLength: main ? 120 : 10,
      maxBufferLength: main ? 30 : 8,
      // No more picture than fits the place it plays in.
      capLevelToPlayerSize: true,
      startLevel: main ? -1 : 0,
    })
    this.hls = hls
    let recovered = false
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) return
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        void classify(data.response?.code ?? 0, stream.othersOpen).then((failure) => this.fail(failure))
      } else if (this.started && !recovered) {
        recovered = true
        hls.recoverMediaError()
      } else {
        this.fail(refused(data.details))
      }
    })
    hls.loadSource(stream.url)
    hls.attachMedia(this.video)
  }

  protected tracks() {
    const hls = this.hls
    if (!hls) return {}
    const track = (active: number) => (t: { name: string; lang?: string }, i: number): Track => ({
      id: String(i), label: t.name || t.lang || `Track ${i + 1}`, active: i === active,
    })
    return { audio: hls.audioTracks.map(track(hls.audioTrack)), subtitles: hls.subtitleTracks.map(track(hls.subtitleTrack)) }
  }

  select(kind: 'audio' | 'subtitles', id: string | null) {
    if (!this.hls) return
    if (kind === 'audio' && id !== null) this.hls.audioTrack = Number(id)
    if (kind === 'subtitles') this.hls.subtitleTrack = id === null ? -1 : Number(id)
  }

  protected release() {
    this.hls?.destroy()
    this.hls = null
  }
}
