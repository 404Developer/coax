// Takes a transport stream apart into pictures and pieces of sound, for the
// player that decodes in the page. It reads H.264, AAC, Dolby and MP3.

export interface Picture {
  /** Seconds on the stream's own clock. */
  pts: number
  /** Decoding can begin here. */
  key: boolean
  /** An entry point that isn't marked as one the way decoders insist on. */
  open: boolean
  /** No other picture needs this one. */
  spare: boolean
  data: Uint8Array
}

export interface Sound { pts: number; codec: string; rate: number; channels: number; data: Uint8Array }

export interface Found {
  /** The codec of the pictures; null when there are none this can read. */
  video: string | null
  /** Whether there is sound, and whether it is of a kind this can read. */
  audio: 'none' | 'known' | 'unknown'
}

interface Track { pid: number; kind: 'h264' | 'aac' | 'ac3' | 'mp3'; parts: Uint8Array[]; size: number; want: number; pts: number; last: number; rest: Uint8Array; base?: number }

const PACKET = 188
const WRAP = 2 ** 33
const NOTHING = new Uint8Array(0)

export class Demux {
  private rest: Uint8Array = NOTHING
  private inStep = false
  private map = -1
  private tables = new Map<number, Uint8Array>()
  private video: Track | null = null
  private audio: Track | null = null
  private codec = ''
  private heard: Found['audio'] = 'none'
  /** A track that turned out to hold MP2, which shares its label with MP3. */
  private old = -1
  private found: Found | null = null

  constructor(private out: { found(what: Found): void; picture(p: Picture): void; sound(s: Sound): void }) {}

  feed(chunk: Uint8Array) {
    const data = this.rest.length ? join([this.rest, chunk]) : chunk
    let at = 0
    while (at + PACKET <= data.length) {
      // After lost data, the next packet has to begin where this one ends, or this isn't one.
      if (data[at] !== 0x47 || (!this.inStep && at + PACKET < data.length && data[at + PACKET] !== 0x47)) { this.inStep = false; at++; continue }
      this.inStep = true
      this.packet(data.subarray(at, at + PACKET))
      at += PACKET
    }
    this.rest = data.slice(at)
  }

  private packet(p: Uint8Array) {
    const pid = ((p[1] & 0x1f) << 8) | p[2]
    const begins = !!(p[1] & 0x40)
    const from = p[3] & 0x20 ? 5 + p[4] : 4
    if (!(p[3] & 0x10) || from >= PACKET) return
    const body = p.subarray(from)
    if (pid === 0 || pid === this.map) this.table(pid, begins, body)
    else if (pid === this.video?.pid) this.collect(this.video, begins, body)
    else if (pid === this.audio?.pid) this.collect(this.audio, begins, body)
  }

  private table(pid: number, begins: boolean, body: Uint8Array) {
    const all = begins ? body.slice(1 + body[0]) : join([this.tables.get(pid) ?? NOTHING, body])
    if (all.length < 3) return void this.tables.set(pid, all)
    const size = 3 + (((all[1] & 0x0f) << 8) | all[2])
    if (all.length < size) return void this.tables.set(pid, all)
    this.tables.delete(pid)
    if (pid === 0) {
      for (let i = 8; i + 4 <= size - 4; i += 4) {
        // Program 0 is the network's own table.
        if (all[i] || all[i + 1]) { this.map = ((all[i + 2] & 0x1f) << 8) | all[i + 3]; return }
      }
    } else if (all[0] === 2) this.programme(all, size)
  }

  private programme(t: Uint8Array, size: number) {
    let video: Track | null = null
    let audio: Track | null = null
    let sounds = 0
    for (let i = 12 + (((t[10] & 0x0f) << 8) | t[11]); i + 5 <= size - 4;) {
      const pid = ((t[i + 1] & 0x1f) << 8) | t[i + 2]
      const more = ((t[i + 3] & 0x0f) << 8) | t[i + 4]
      const type = t[i]
      let dolby = type === 0x81 || type === 0x87
      // Europe marks Dolby as private data and says what it is in a descriptor.
      if (type === 6) for (let d = i + 5; d + 1 < i + 5 + more; d += 2 + t[d + 1]) if (t[d] === 0x6a || t[d] === 0x7a) dolby = true
      const kind = pid === this.old ? null : type === 0x0f ? 'aac' : dolby ? 'ac3' : type === 3 || type === 4 ? 'mp3' : null
      if (type === 0x1b) video ??= this.track(this.video, pid, 'h264')
      else if (kind) audio ??= this.track(this.audio, pid, kind)
      if (kind || type === 0x11 || pid === this.old) sounds++
      i += 5 + more
    }
    this.video = video
    this.audio = audio
    this.heard = audio ? 'known' : sounds ? 'unknown' : 'none'
    if (!video) this.tell({ video: null, audio: this.heard })
  }

  private track(was: Track | null, pid: number, kind: Track['kind']): Track {
    return was?.pid === pid && was.kind === kind ? was : { pid, kind, parts: [], size: 0, want: 0, pts: NaN, last: NaN, rest: NOTHING }
  }

  private tell(what: Found) {
    if (this.found?.video === what.video && this.found.audio === what.audio) return
    this.found = what
    this.out.found(what)
  }

  private collect(track: Track, begins: boolean, body: Uint8Array) {
    if (begins) {
      this.finish(track)
      // Every piece starts with 00 00 01, and says when it is due.
      if (body.length < 9 || body[0] || body[1] || body[2] !== 1) return
      const size = (body[4] << 8) | body[5]
      track.want = size && size - 3 - body[8]
      track.pts = body[7] & 0x80 && body.length >= 14 ? unroll(track, stamp(body, 9)) : NaN
      body = body.subarray(9 + body[8])
      track.size = 0
      track.parts = [body]
    } else if (track.parts.length) track.parts.push(body)
    else return
    track.size += body.length
    // Sound says how long it is, so it needn't wait for the next piece.
    if (track.kind !== 'h264' && track.want && track.size >= track.want) this.finish(track)
  }

  private finish(track: Track) {
    if (!track.parts.length) return
    const data = join(track.parts)
    track.parts = []
    if (track.kind === 'h264') this.picture(data, track.pts)
    else this.sounds(track, data)
  }

  private picture(data: Uint8Array, pts: number) {
    if (Number.isNaN(pts)) return
    let sets = false
    for (let i = 0; i + 4 < data.length; i++) {
      if (data[i + 2] > 1) { i += 2; continue }
      if (data[i] || data[i + 1] || data[i + 2] !== 1) continue
      const type = data[i + 3] & 0x1f
      if (type === 7) {
        sets = true
        this.codec = `avc1.${[4, 5, 6].map((n) => data[i + n].toString(16).padStart(2, '0')).join('')}`
      } else if (type === 1 || type === 5) {
        const whole = type === 5
        const open = !whole && sets && intra(data.subarray(i + 4, i + 16))
        if (this.codec) {
          this.tell({ video: this.codec, audio: this.heard })
          this.out.picture({ pts, key: whole || open, open, spare: !(data[i + 3] & 0x60), data })
        }
        return
      }
      i += 3
    }
  }

  /** Cuts sound into the frames it is made of; one may begin in one piece and end in the next. */
  private sounds(track: Track, data: Uint8Array) {
    if (track.kind === 'mp3' && data[0] === 0xff && (data[1] & 0xe6) === 0xe4) {
      this.old = track.pid
      this.audio = null
      this.heard = 'unknown'
      return
    }
    const carried = track.rest.length
    const all = carried ? join([track.rest, data]) : data
    let pts = track.last
    let at = 0
    while (at + 8 <= all.length) {
      const frame = track.kind === 'aac' ? adts(all, at) : track.kind === 'ac3' ? dolby(all, at) : layer3(all, at)
      if (!frame) { at++; continue }
      if (at + frame.size > all.length) break
      // The time given is that of the first frame that begins in this piece.
      if (at >= carried && !Number.isNaN(track.pts)) { pts = track.pts; track.pts = NaN }
      if (!Number.isNaN(pts)) {
        this.out.sound({ pts, codec: frame.codec, rate: frame.rate, channels: frame.channels, data: all.slice(at, at + frame.size) })
        pts += frame.samples / frame.rate
      }
      at += frame.size
    }
    track.last = pts
    track.rest = all.slice(at)
  }
}

function join(parts: Uint8Array[]) {
  if (parts.length === 1) return parts[0]
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) { all.set(part, at); at += part.length }
  return all
}

/** A time of 33 bits, which is more than bit operators can hold. */
const stamp = (b: Uint8Array, i: number) => ((b[i] >> 1) & 7) * 2 ** 30 + ((b[i + 1] << 22) | ((b[i + 2] >> 1) << 15) | (b[i + 3] << 7) | (b[i + 4] >> 1))

/** Seconds, carrying on past the point where the stream's counter starts again. */
function unroll(track: { base?: number }, ticks: number) {
  const base = track.base ?? ticks
  const time = ticks + Math.round((base - ticks) / WRAP) * WRAP
  track.base = time
  return time / 90000
}

/** Whether a slice, given from just after its type, can be decoded on its own. */
function intra(slice: Uint8Array) {
  let bit = 0
  const next = () => (slice[bit >> 3] >> (7 - (bit++ & 7))) & 1
  const golomb = () => {
    let zeros = 0
    while (!next() && zeros < 16) zeros++
    let value = 1
    for (let i = 0; i < zeros; i++) value = value * 2 + next()
    return value - 1
  }
  golomb()
  return golomb() % 5 === 2
}

interface Frame { size: number; samples: number; codec: string; rate: number; channels: number }

const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]

function adts(b: Uint8Array, i: number): Frame | null {
  if (b[i] !== 0xff || (b[i + 1] & 0xf6) !== 0xf0) return null
  const rate = RATES[(b[i + 2] >> 2) & 15]
  const size = ((b[i + 3] & 3) << 11) | (b[i + 4] << 3) | (b[i + 5] >> 5)
  if (!rate || size < 8) return null
  return { size, samples: 1024, codec: `mp4a.40.${(b[i + 2] >> 6) + 1}`, rate, channels: (((b[i + 2] & 1) << 2) | (b[i + 3] >> 6)) || 2 }
}

const DOLBY_RATES = [48000, 44100, 32000]
const DOLBY_BITS = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640]
const DOLBY_CHANNELS = [2, 1, 2, 3, 3, 4, 4, 5]

function dolby(b: Uint8Array, i: number): Frame | null {
  if (b[i] !== 0x0b || b[i + 1] !== 0x77) return null
  const rate = DOLBY_RATES[b[i + 4] >> 6]
  if (!rate) return null
  if (b[i + 5] >> 3 > 10) {
    const blocks = [1, 2, 3, 6][(b[i + 4] >> 4) & 3]
    const mode = (b[i + 4] >> 1) & 7
    return { size: ((((b[i + 2] & 7) << 8) | b[i + 3]) + 1) * 2, samples: blocks * 256, codec: 'ec-3', rate, channels: DOLBY_CHANNELS[mode] + (b[i + 4] & 1) }
  }
  const bits = DOLBY_BITS[(b[i + 4] & 63) >> 1]
  if (!bits) return null
  const words = rate === 48000 ? bits * 2 : rate === 32000 ? bits * 3 : Math.floor((bits * 96000) / 44100) + (b[i + 4] & 1)
  const mode = b[i + 6] >> 5
  // Whether there is a bass channel comes after bits that only some layouts have.
  const skip = 3 + (mode & 1 && mode !== 1 ? 2 : 0) + (mode & 4 ? 2 : 0) + (mode === 2 ? 2 : 0)
  return { size: words * 2, samples: 1536, codec: 'ac-3', rate, channels: DOLBY_CHANNELS[mode] + ((((b[i + 6] << 8) | b[i + 7]) >> (15 - skip)) & 1) }
}

const MP3_BITS = [[0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]]

function layer3(b: Uint8Array, i: number): Frame | null {
  if (b[i] !== 0xff || (b[i + 1] & 0xe6) !== 0xe2) return null
  const version = (b[i + 1] >> 3) & 3
  const rate = ([44100, 48000, 32000][(b[i + 2] >> 2) & 3] ?? 0) / (version === 3 ? 1 : version === 2 ? 2 : 4)
  const bits = MP3_BITS[version === 3 ? 0 : 1][b[i + 2] >> 4]
  if (!rate || !bits || version === 1) return null
  const samples = version === 3 ? 1152 : 576
  return { size: Math.floor((samples * bits * 125) / rate) + ((b[i + 2] >> 1) & 1), samples, codec: 'mp3', rate, channels: b[i + 3] >> 6 === 3 ? 1 : 2 }
}
