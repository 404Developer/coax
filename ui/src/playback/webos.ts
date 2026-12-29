// LG webOS: the TV's own media pipeline plays transport streams and HLS in
// hardware, including Dolby audio. If it refuses, the manager retries with MSE.

import { StreamFailure, type OpenedStream } from '../engine/types'
import { ElementMedia } from './element'
import type { Backend, Media, MediaEvents } from './manager'
import type { Role } from './ledger'
import { MseBackend, type Classify } from './mse'

const TYPES = { ts: 'video/mp2t', hls: 'application/vnd.apple.mpegurl' }

export class WebosBackend implements Backend {
  /** Apps get one hardware video pipeline. */
  decoders = 1
  converts = false
  private mse: MseBackend

  constructor(classify: Classify) {
    this.mse = new MseBackend(1, false, classify)
  }

  open(stream: OpenedStream, role: Role, events: MediaEvents): Media {
    return stream.player === 'mse' ? this.mse.open(stream, role, events) : new PipelineMedia(stream, events)
  }
}

/** How long a pipeline may claim to play without the clock moving. */
const PROOF_MS = 8000

class PipelineMedia extends ElementMedia {
  private proof?: ReturnType<typeof setTimeout>

  constructor(stream: OpenedStream, events: MediaEvents) {
    super(events)
    // The declared type picks the pipeline; servers often mislabel streams.
    const source = document.createElement('source')
    source.src = stream.url
    source.type = TYPES[stream.kind]
    // Says neither what went wrong nor sets `video.error`. The next player gives
    // a real reason if the source itself is at fault.
    source.onerror = () => this.fail(new StreamFailure('format', "This device can't play the channel's video format."))
    this.video.appendChild(source)
    this.video.load()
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
    this.proof = setTimeout(() => this.fail(new StreamFailure('format', "This device can't play the channel's video format.")), PROOF_MS)
  }

  protected release() {
    clearTimeout(this.proof)
    this.video.ontimeupdate = null
  }
}
