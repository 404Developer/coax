// LG webOS: the TV's own media pipeline plays transport streams and HLS in
// hardware, including Dolby audio. If it refuses, the manager retries with MSE.

import type { OpenedStream } from '../engine/types'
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

class PipelineMedia extends ElementMedia {
  constructor(stream: OpenedStream, events: MediaEvents) {
    super(events)
    // The declared type picks the pipeline; servers often mislabel streams.
    const source = document.createElement('source')
    source.src = stream.url
    source.type = TYPES[stream.kind]
    source.onerror = () => this.video.onerror?.(new Event('error'))
    this.video.appendChild(source)
    this.video.load()
  }

  protected release() {}
}
