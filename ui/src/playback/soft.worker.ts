// Decodes a channel on the processor and draws it, away from the page so that
// neither holds the other up. `soft.ts` is the page's side.

import { Demux, type Picture, type Sound } from './ts'

export type Order =
  | { open: string; canvas: OffscreenCanvas; reserve: number }
  | { reserve: number }
  | { width: number }
  | { audible: boolean }
  | { paused: boolean }
  | { live: true }

export interface Clock { pts: number; at: number; going: boolean }

export type Report =
  | { status: number }
  | { broken: string }
  | { ended: true }
  | { first: true }
  | { ranDry: true }
  | { clock: Clock }
  | { silent: boolean }
  | { sound: Float32Array[]; rate: number; pts: number; turn: number }
  | { pts: number; newest: number; drawn: number; dropped: number; width: number; height: number; dry: boolean }

/** The page and this worker count from different moments, but by the same clock. */
const now = () => performance.timeOrigin + performance.now()

const RESERVE = 1
const GATHER_MS = 6000
/** Seconds to stop for at most, however much would be nice to have. */
const GATHER = 4
/** What is waiting to be decoded, before the source is asked to hold on. */
const MOST_SECONDS = 20
const MOST_BYTES = 40e6
/** Decoded pictures in hand: enough to ride out a busy moment, at any rate of pictures. */
const IN_HAND = 0.25
const MOST_IN_HAND = 16
/** Nobody sees a picture that is late by less, or hears it. */
const SLACK = 0.025
/** A slice that decoders take for the start of a stream; they skip it as broken. */
const STUB = [0, 0, 1, 0x65, 0x88, 0x80]

const say = (report: Report, move: Transferable[] = []) => (self as unknown as Worker).postMessage(report, move)
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

let pictures: Picture[] = []
let sounds: Sound[] = []
let bytes = 0
const frames: VideoFrame[] = []
let decoder: VideoDecoder | null = null
let codec = ''
/** Until the next picture that decoding can start from. */
let lost = true
let troubles = 0

let clock: Clock = { pts: 0, at: 0, going: false }
let paused = false
let gathering = now()
let reserve = RESERVE
let newest = NaN
let shown = NaN
let drawn = 0
let dropped = 0
let size = { width: 0, height: 0 }

const time = () => (clock.going ? clock.pts + (now() - clock.at) / 1000 : clock.pts)
const due = (frame: VideoFrame) => frame.timestamp / 1e6

function setClock(pts: number, going: boolean) {
  clock = { pts, at: now(), going }
  say({ clock })
}

// ---- receiving ---------------------------------------------------------------

const demux = new Demux({
  found(what) {
    if (!what.video) return say({ broken: 'no H.264 pictures' })
    say({ silent: what.audio === 'unknown' })
    if (codec === what.video) return
    codec = what.video
    void VideoDecoder.isConfigSupported({ codec }).then((answer) => { if (!answer.supported) say({ broken: codec }) }, () => say({ broken: codec }))
    decoder?.close()
    decoder = null
    lost = true
  },
  picture(p) {
    pictures.push(p)
    bytes += p.data.length
    newest = p.pts
    decode()
  },
  sound(s) {
    sounds.push(s)
    // Far more than the pictures ever hold means nothing is using it up.
    if (sounds.length > 3000) sounds.splice(0, 1000)
  },
})

async function receive(url: string) {
  try {
    const reply = await fetch(url, { cache: 'no-store' })
    if (!reply.ok || !reply.body) return say({ status: reply.status })
    const reader = reply.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return say({ ended: true })
      demux.feed(value)
      while (bytes > MOST_BYTES || (pictures.length && newest - pictures[0].pts > MOST_SECONDS)) await wait(100)
    }
  } catch {
    say({ status: 0 })
  }
}

// ---- pictures ----------------------------------------------------------------

function start() {
  decoder = new VideoDecoder({
    output(frame) {
      troubles = 0
      frames.push(frame)
    },
    error(problem) {
      // Damage passes: go on from the next entry point.
      decoder = null
      lost = true
      if (++troubles > 5) say({ broken: problem.message })
    },
  })
  // The TV's own decoder belongs to the channel beside this one.
  decoder.configure({ codec, hardwareAcceleration: 'prefer-software' })
}

const supplied = () => frames.length >= MOST_IN_HAND || (frames.length > 2 && due(frames[frames.length - 1]) - due(frames[0]) >= IN_HAND)

/** Leaves out what comes before `count`. */
function skip(count: number) {
  for (const p of pictures.splice(0, count)) bytes -= p.data.length
}

function decode() {
  while (pictures.length && codec) {
    const p = pictures[0]
    if (lost && !p.key) { skip(1); continue }
    if (decoder && (decoder.decodeQueueSize > 3 || supplied())) return
    const late = clock.going ? time() - p.pts : 0
    if (late > 1 && late < 30) {
      // Too far behind to catch up picture by picture.
      let next = pictures.length - 1
      while (next > 0 && !(pictures[next].key && pictures[next].pts <= time() + 0.5)) next--
      if (next > 0) { dropped += next; skip(next); continue }
    }
    skip(1)
    // A little behind: leave out what nothing else depends on.
    if (late > -SLACK && p.spare && !lost) { dropped++; continue }
    try {
      if (!decoder) start()
      const data = lost && p.open ? new Uint8Array([...STUB, ...p.data]) : p.data
      decoder!.decode(new EncodedVideoChunk({ type: lost ? 'key' : p.key && !p.open ? 'key' : 'delta', timestamp: Math.round(p.pts * 1e6), data }))
      lost = false
    } catch (problem) {
      decoder = null
      lost = true
      if (++troubles > 5) return say({ broken: (problem as Error).message })
    }
  }
}

function tick() {
  decode()
  hear()
  if (paused) return
  if (gathering) {
    const waited = now() - gathering
    if (!frames.length) return
    const ahead = newest - due(frames[0])
    if (ahead < reserve && (waited < GATHER_MS || ahead < 0.2)) return
    gathering = 0
    setClock(due(frames[0]), true)
  }
  // The source's clock jumped: go with it.
  if (frames.length && Math.abs(due(frames[0]) - time()) > 3) setClock(due(frames[0]), true)
  const t = time() + 0.004
  // Screens redraw at their own beat, so now and then two are due at once and
  // then none. The second waits its turn, unless this one is really late.
  while (frames.length > 1 && due(frames[1]) < t - SLACK) { frames.shift()!.close(); dropped++ }
  const next = frames.length && due(frames[0]) <= t ? frames.shift() : undefined
  if (next) {
    shown = due(next)
    draw(next)
    next.close()
    if (!drawn++) say({ first: true })
  } else if (!frames.length && t - shown > 0.3) {
    // Nothing left to show: save up before going on, so it doesn't stop all the time.
    gathering = now()
    // The page answers with how much to save up this time.
    say({ ranDry: true })
    setClock(shown, false)
  }
}

// ---- drawing -----------------------------------------------------------------

let canvas: OffscreenCanvas
let paint: (frame: VideoFrame) => void
let room = 960

function draw(frame: VideoFrame) {
  size = { width: frame.displayWidth, height: frame.displayHeight }
  const width = Math.min(size.width, room)
  const height = Math.round((width * size.height) / size.width)
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
  paint(frame)
}

/** Several times faster than a plain canvas on a TV. */
function withGraphics(): typeof paint | null {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false })
  if (!gl) return null
  canvas.addEventListener('webglcontextlost', () => say({ status: 0 }))
  const program = gl.createProgram()!
  const add = (type: number, text: string) => {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, `#version 300 es\n${text}`)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  add(gl.VERTEX_SHADER, 'out vec2 c;void main(){vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1);c=vec2(q.x,1.-q.y);gl_Position=vec4(q*2.-1.,0,1);}')
  add(gl.FRAGMENT_SHADER, 'precision mediump float;in vec2 c;uniform sampler2D s;out vec4 o;void main(){o=texture(s,c);}')
  gl.linkProgram(program)
  gl.useProgram(program)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value)
  return (frame) => {
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }
}

function plainly(): typeof paint {
  const context = canvas.getContext('2d', { alpha: false })!
  return (frame) => context.drawImage(frame, 0, 0, canvas.width, canvas.height)
}

// ---- sound -------------------------------------------------------------------

let audible = false
let ears: AudioDecoder | null = null
let tuned = ''
/** Goes up whenever sound that is still on its way has become useless. */
let turn = 0
let deaf = 0

function hush() {
  turn++
  if (ears && ears.state !== 'closed') ears.close()
  ears = null
}

/** Sound is only decoded while it is wanted, and just ahead of its time. */
function hear() {
  const t = time()
  let old = 0
  // What is far off belongs to the other side of a jump in the clock.
  while (old < sounds.length && sounds[old].pts < t - 0.1 && (clock.going || sounds[old].pts < t - 30)) old++
  if (old) sounds.splice(0, old)
  if (!audible || !clock.going || deaf > 5) return
  while (sounds.length && sounds[0].pts < t + 0.6) {
    const s = sounds.shift()!
    const kind = `${s.codec} ${s.rate} ${s.channels}`
    if (!ears || tuned !== kind) {
      if (ears && ears.state !== 'closed') ears.close()
      tuned = kind
      const mine = turn
      ears = new AudioDecoder({
        output(piece) {
          deaf = 0
          const planes = Array.from({ length: piece.numberOfChannels }, (_, planeIndex) => {
            const plane = new Float32Array(piece.numberOfFrames)
            piece.copyTo(plane, { planeIndex, format: 'f32-planar' })
            return plane
          })
          say({ sound: planes, rate: piece.sampleRate, pts: piece.timestamp / 1e6, turn: mine }, planes.map((p) => p.buffer))
          piece.close()
        },
        error() {
          ears = null
          if (++deaf > 5) say({ silent: true })
        },
      })
      try { ears.configure({ codec: s.codec, sampleRate: s.rate, numberOfChannels: s.channels }) } catch { deaf = 9; ears = null; return say({ silent: true }) }
    }
    try { ears.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(s.pts * 1e6), data: s.data })) } catch { ears = null; deaf++ }
  }
}

// ---- orders ------------------------------------------------------------------

self.onmessage = ({ data: order }: MessageEvent<Order>) => {
  if ('open' in order) {
    canvas = order.canvas
    paint = withGraphics() ?? plainly()
    reserve = Math.max(RESERVE, Math.min(order.reserve, GATHER))
    void receive(order.open)
    let last = 0
    const run = () => { last = now(); tick() }
    const loop = () => { run(); requestAnimationFrame(loop) }
    loop()
    // Engines may stop asking for pictures that nobody sees, and the stream has to go on.
    setInterval(() => { if (now() - last > 100) run() }, 50)
    setInterval(() => {
      const t = drawn ? time() : 0
      say({ pts: t, newest: drawn ? newest : 0, drawn, dropped, ...size, dry: !!gathering })
    }, 500)
  } else if ('reserve' in order) {
    reserve = Math.max(RESERVE, Math.min(order.reserve, GATHER))
  } else if ('width' in order) {
    room = Math.max(320, Math.min(1280, order.width))
  } else if ('audible' in order) {
    if (order.audible === audible) return
    audible = order.audible
    hush()
    say({ clock })
  } else if ('paused' in order) {
    if (order.paused === paused) return
    paused = order.paused
    hush()
    if (!gathering && drawn) setClock(time(), !paused)
  } else if ('live' in order) {
    let next = pictures.length - 1
    while (next > 0 && !pictures[next].key) next--
    if (next <= 0) return
    skip(next)
    frames.splice(0).forEach((frame) => frame.close())
    decoder?.close()
    decoder = null
    lost = true
    hush()
    setClock(pictures[0].pts, false)
    gathering = now()
    reserve = 0
  }
}
