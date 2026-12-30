import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenedStream, StreamFailure } from '../../ui/src/engine/types'
import type { Media } from '../../ui/src/playback/manager'

/** mpegts.js without a browser: tests say what it reports. */
const heard = new Map<string, (...args: unknown[]) => void>()
vi.mock('mpegts.js', () => ({
  default: {
    LoggingControl: { applyConfig() {} },
    Events: { ERROR: 'error', STATISTICS_INFO: 'statistics', LOADING_COMPLETE: 'complete' },
    ErrorTypes: { NETWORK_ERROR: 'NetworkError' },
    ErrorDetails: { NETWORK_STATUS_CODE_INVALID: 'HttpStatusCodeInvalid' },
    createPlayer: () => ({ on: (name: string, told: () => void) => heard.set(name, told), attachMediaElement() {}, load() {}, destroy() {} }),
  },
}))

const { MseBackend } = await import('../../ui/src/playback/mse')

let video: Record<string, unknown>
let failures: StreamFailure[]
let media: Media

async function open(stream: Partial<OpenedStream>) {
  const events = { playing() {}, state() {}, failed: (error: StreamFailure) => void failures.push(error) }
  media = new MseBackend(4, true, async () => { throw new Error('not asked') }).open({ token: 't', url: 'u', kind: 'ts', player: 'mse', othersOpen: false, ...stream }, 'main', events)
  await vi.waitFor(() => expect(heard.has('statistics')).toBe(true))
}
/** Seconds of reports, as mpegts.js gives them every 0.6 s. */
const report = (seconds: number, speed = 500) => { for (let i = 0; i < Math.round(seconds / 0.6); i++) heard.get('statistics')!({ speed }) }

beforeEach(() => {
  failures = []
  heard.clear()
  video = { classList: { toggle() {} }, setAttribute() {}, removeAttribute() {}, play: async () => {}, pause() {}, load() {}, remove() {}, buffered: { length: 0 }, currentTime: 0 }
  vi.stubGlobal('document', { createElement: () => video })
})
afterEach(() => { void media.close(); vi.unstubAllGlobals() })

describe('a channel that sends data but shows no picture', () => {
  it('blames the format soon when nobody knows it', async () => {
    await open({})
    report(6.6)
    expect(failures).toEqual([])
    report(0.6)
    expect(failures.map((f) => [f.kind, f.detail])).toEqual([['format', 'no picture after 7 seconds of data']])
  })

  it('gives a source time when its formats are known to play', async () => {
    await open({ known: true })
    report(13.8)
    expect(failures).toEqual([])
    report(0.6)
    expect(failures.map((f) => [f.kind, f.detail])).toEqual([['format', 'no picture after 14 seconds of data']])
  })

  it('never blames the format while nothing arrives, or once it has played', async () => {
    await open({ known: true })
    report(60, 0)
    ;(video.onplaying as () => void)()
    report(60)
    expect(failures).toEqual([])
  })

  it('passes on what the player and the browser said', async () => {
    await open({ known: true })
    heard.get('error')!('MediaError', 'MediaCodecUnsupported', { msg: 'avc1.f4001f' })
    video.error = { code: 3, message: 'PIPELINE_ERROR_DECODE' }
    ;(video.onerror as () => void)()
    expect(failures.map((f) => [f.kind, f.detail])).toEqual([['format', 'MediaCodecUnsupported, avc1.f4001f'], ['format', 'PIPELINE_ERROR_DECODE']])
  })
})

describe('a source that hiccups', () => {
  /** The browser's side: `ahead` seconds are there to play. */
  const have = (ahead: number) => { video.buffered = { length: 1, start: () => 0, end: () => (video.currentTime as number) + ahead } }
  const told: Record<string, unknown>[] = []
  async function playing() {
    told.length = 0
    video.paused = false
    video.readyState = 4
    video.videoWidth = 1280
    video.pause = () => { video.paused = true }
    video.play = async () => { video.paused = false }
    await open({ known: true })
    ;(media as unknown as { events: { state(s: object): void } }).events.state = (s) => void told.push(s as Record<string, unknown>)
    vi.useFakeTimers()
    vi.advanceTimersByTime(0)
    ;(video.onplaying as () => void)()
  }
  /** Time passes as in the app, half a second at a time. */
  const tick = () => (media as unknown as { tick(): void }).tick()
  const wait = (seconds: number) => { for (let i = 0; i < seconds * 2; i++) { vi.advanceTimersByTime(500); tick() } }
  afterEach(() => { vi.useRealTimers() })

  it('gathers a little before going on, and says that it is buffering', async () => {
    await playing()
    have(0)
    ;(video.onwaiting as () => void)()
    expect(video.paused).toBe(true)
    have(1)
    wait(1)
    expect(video.paused).toBe(true)
    expect(told.at(-1)).toMatchObject({ buffering: true })
    have(2.1)
    wait(0.5)
    expect(video.paused).toBe(false)
    expect(told.at(-1)).toMatchObject({ buffering: false })
    expect(told.some((s) => s.paused)).toBe(false)
  })

  it('makes do with less when no more comes, and with none when the viewer presses play', async () => {
    await playing()
    have(0)
    ;(video.onwaiting as () => void)()
    have(0.8)
    wait(5)
    expect(video.paused).toBe(true)
    wait(2)
    expect(video.paused).toBe(false)
    have(0)
    ;(video.onwaiting as () => void)()
    media.play()
    expect(video.paused).toBe(false)
  })

  it('leaves a pause to the viewer, and a jump within what is there to the browser', async () => {
    await playing()
    have(20)
    ;(video.onwaiting as () => void)()
    expect(video.paused).toBe(false)
    have(0)
    ;(video.onwaiting as () => void)()
    media.pause()
    have(10)
    wait(3)
    expect(video.paused).toBe(true)
  })
})
