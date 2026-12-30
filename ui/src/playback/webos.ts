// LG webOS: the TV's own media pipeline plays transport streams and HLS in
// hardware, including Dolby audio. If it refuses, the manager retries with MSE.

import { StreamFailure, type OpenedStream } from '../engine/types'
import { ElementMedia } from './element'
import type { Backend, Media, MediaEvents } from './manager'
import type { Role } from './ledger'
import { MseBackend, type Classify } from './mse'
import { SoftMedia, canDecode } from './soft'

const TYPES = { ts: 'video/mp2t', hls: 'application/vnd.apple.mpegurl' }

export class WebosBackend implements Backend {
  /** Apps are promised one hardware video pipeline. */
  decoders = 1
  /** A second channel is decoded in the page, which older sets can't do. */
  together = canDecode() ? 2 : 1
  converts = false
  private mse: MseBackend
  /** What has the pipeline. A second <video> would wait for it for ever. */
  private holder: Media | null = null

  constructor(private classify: Classify) {
    this.mse = new MseBackend(1, false, classify)
  }

  open(stream: OpenedStream, role: Role, events: MediaEvents): Media {
    if (this.holder) return new SoftMedia(stream, events, this.classify)
    const media = stream.player === 'mse' ? this.mse.open(stream, role, events) : new PipelineMedia(stream, events, this.classify)
    const close = media.close.bind(media)
    media.close = () => {
      if (this.holder === media) this.holder = null
      return close()
    }
    return (this.holder = media)
  }
}

/** How long a pipeline may claim to play without the clock moving. */
const PROOF_MS = 8000

class PipelineMedia extends ElementMedia {
  protected readonly player = "The TV's own player"
  private proof?: ReturnType<typeof setTimeout>

  constructor(private stream: OpenedStream, events: MediaEvents, private classify: Classify) {
    super(events)
    // The declared type picks the pipeline; servers often mislabel streams.
    const source = document.createElement('source')
    source.src = stream.url
    source.type = TYPES[stream.kind]
    // Unlike other failures, this one doesn't set `video.error`.
    source.onerror = () => this.refused()
    this.video.appendChild(source)
    this.video.load()
  }

  /** A source that said no shouldn't be asked again with another player. */
  private async refused() {
    const answer = await this.stream.status?.().catch(() => null)
    if (answer && answer.status >= 400) this.fail(await this.classify(answer.status, this.stream.othersOpen, answer.said))
    else this.fail(new StreamFailure('format', "This device can't play the channel's video format."))
  }

  /** Some pipelines report playing and then hold one still frame. */
  protected begin() {
    if (this.started) return super.begin()
    if (this.proof) return
    const from = this.video.currentTime
    this.video.ontimeupdate = () => {
      if (this.video.currentTime <= from) return
      this.release()
      super.begin()
    }
    this.proof = setTimeout(() => void this.refused(), PROOF_MS)
  }

  protected release() {
    clearTimeout(this.proof)
    this.video.ontimeupdate = null
  }
}
