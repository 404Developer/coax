// Older channels send each picture as two halves, taken one after the other.
// Web engines show both at once, which leaves a comb along everything that
// moves. This draws them in turn over the video, on the graphics card. What
// stands still, or was never in halves, stays as sharp as it was.

const VERTEX = `#version 300 es
out vec2 c;
void main() { vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1); c = vec2(q.x, 1. - q.y); gl_Position = vec4(q * 2. - 1., 0, 1); }`

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 c;
uniform sampler2D now;
uniform sampler2D before;
/** Which lines belong to the half that is shown: 0 for the top one. */
uniform float half_;
out vec4 o;
vec2 size;
float line;
vec3 at(float x, float y) { return texture(now, vec2(c.x + x / size.x, (line + y + .5) / size.y)).rgb; }
vec3 was(float y) { return texture(before, vec2(c.x, (line + y + .5) / size.y)).rgb; }
float gap(vec3 a, vec3 b) { return dot(abs(a - b), vec3(.3, .59, .11)); }
/** How far a line sticks out from both of its neighbours, the same way. */
float comb(vec3 up, vec3 here, vec3 down) {
  float a = dot(here - up, vec3(.3, .59, .11)), b = dot(here - down, vec3(.3, .59, .11));
  return a * b > 0. ? min(abs(a), abs(b)) : 0.;
}
void main() {
  size = vec2(textureSize(now, 0));
  line = floor(c.y * size.y);
  vec3 here = at(0., 0.);
  o = vec4(here, 1);
  if (mod(line, 2.) == half_) return;
  vec3 up = at(0., -1.), down = at(0., 1.);
  float moved = max(gap(here, was(0.)), max(gap(up, was(-1.)), gap(down, was(1.))));
  if (moved < .01) return;
  float combed = max(comb(up, here, down), max(comb(at(-2., -1.), at(-2., 0.), at(-2., 1.)), comb(at(2., -1.), at(2., 0.), at(2., 1.))));
  combed = max(combed, max(comb(at(0., -3.), at(0., -2.), up), comb(down, at(0., 2.), at(0., 3.))));
  // Between the lines above and below, along whichever slope fits best.
  vec3 a = at(-1., -1.), b = at(1., 1.), e = at(1., -1.), f = at(-1., 1.);
  float flat_ = gap(up, down) - .02, left = gap(a, b), right = gap(e, f);
  vec3 between = left < flat_ && left <= right ? (a + b) / 2. : right < flat_ ? (e + f) / 2. : (up + down) / 2.;
  o.rgb = mix(here, between, smoothstep(.015, .05, combed) * smoothstep(.01, .03, moved));
}`

/** Below this share of its own height, a picture is too small for a comb to show. */
const SMALL = 0.6

export class Smooth {
  readonly canvas = document.createElement('canvas')
  private gl: WebGL2RenderingContext
  private half: WebGLUniformLocation
  private textures: WebGLTexture[]
  private closed = false
  private waiting = 0
  private second?: ReturnType<typeof setTimeout>
  private last = 0
  /** Seconds a picture lasts, both halves together. */
  private length = 0.04
  drawn = 0

  /** Nothing without a graphics card: the picture stays as it was. */
  static over(video: HTMLVideoElement, bottomFirst: boolean): Smooth | null {
    if (!('requestVideoFrameCallback' in video)) return null
    try {
      return new Smooth(video, bottomFirst ? 1 : 0)
    } catch {
      return null
    }
  }

  private constructor(private video: HTMLVideoElement, private first: 0 | 1) {
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, failIfMajorPerformanceCaveat: true })
    if (!gl) throw new Error('no graphics')
    this.gl = gl
    const program = gl.createProgram()!
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, text)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('no shader')
    gl.useProgram(program)
    gl.uniform1i(gl.getUniformLocation(program, 'now'), 0)
    gl.uniform1i(gl.getUniformLocation(program, 'before'), 1)
    this.half = gl.getUniformLocation(program, 'half_')!
    this.textures = [0, 1].map(() => {
      const texture = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, texture)
      for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      return texture
    })
    this.canvas.hidden = true
    this.canvas.addEventListener('webglcontextlost', () => this.close())
    this.next()
  }

  private next() { this.waiting = this.video.requestVideoFrameCallback((_, about) => this.frame(about.mediaTime)) }

  private frame(time: number) {
    if (this.closed) return
    this.next()
    const { gl, video, canvas } = this
    const [width, height] = [video.videoWidth, video.videoHeight]
    canvas.hidden = !height || video.clientHeight * devicePixelRatio < height * SMALL
    if (canvas.hidden) return
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
    const step = time - this.last
    this.last = time
    if (step > 0.01 && step < 0.07) this.length = step
    this.textures.reverse()
    this.textures.forEach((texture, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, texture) })
    gl.activeTexture(gl.TEXTURE0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)
    this.draw(this.first)
    clearTimeout(this.second)
    // At 50 or 60 whole pictures a second there are no halves to show in between.
    if (this.length > 1 / 35 && !video.paused) this.second = setTimeout(() => this.draw(1 - this.first), this.length * 500)
  }

  private draw(half: number) {
    const { gl, canvas } = this
    if (this.closed) return
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.uniform1f(this.half, half)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    this.drawn++
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.second)
    this.video.cancelVideoFrameCallback(this.waiting)
    this.canvas.remove()
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
