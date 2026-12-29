import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionLedger, type SourceLimits } from '../../ui/src/playback/ledger'
import { PlaybackManager, type Backend, type Media, type MediaEvents } from '../../ui/src/playback/manager'
import { StreamFailure, type Engine, type OpenedStream, type OpenOptions } from '../../ui/src/engine/types'

/** A provider that counts what is really open, like the server would. */
class FakeProvider implements Pick<Engine, 'open' | 'close'> {
  live = new Map<string, string>()
  peak = 0
  total = 0
  openMs = 5
  closeMs = 5
  fail: (channel: string, options: OpenOptions) => StreamFailure | null = () => null

  async open(channel: string, options: OpenOptions, signal: AbortSignal): Promise<OpenedStream> {
    const token = `${channel}#${++this.total}`
    this.live.set(token, channel)
    this.peak = Math.max(this.peak, this.live.size)
    try {
      await new Promise<void>((ok, stop) => {
        setTimeout(ok, this.openMs)
        signal.addEventListener('abort', () => setTimeout(() => stop(new Error('aborted')), 1))
      })
      const failure = this.fail(channel, options)
      if (failure) throw failure
    } catch (error) {
      this.live.delete(token)
      throw error
    }
    return { token, url: `mock:${channel}`, kind: 'ts', player: 'mse', othersOpen: false }
  }
  async close(stream: OpenedStream) {
    await new Promise((r) => setTimeout(r, this.closeMs))
    this.live.delete(stream.token)
  }
}

class FakeBackend implements Backend {
  decoders = 9
  converts = true
  opened: { stream: OpenedStream; role: string; events: MediaEvents; media: Media & { calls: string[] } }[] = []
  startMs = 3
  open(stream: OpenedStream, role: 'main' | 'preview', events: MediaEvents) {
    const calls: string[] = []
    const note = (name: string) => (...args: unknown[]) => void calls.push([name, ...args.map(String)].join(' '))
    const media = {
      calls, attach: (_: unknown, layout: string) => note('attach')(layout), sound: note('sound'), play: note('play'),
      pause: note('pause'), seek: note('seek'), live: note('live'), select: note('select'), close: note('close'),
    } as unknown as Media & { calls: string[] }
    this.opened.push({ stream, role, events, media })
    setTimeout(() => events.playing(), this.startMs)
    return media
  }
}

const host = {} as HTMLElement
const a = { id: 'a', provider: 'p' }
const b = { id: 'b', provider: 'p' }
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms))

let limits: SourceLimits
let provider: FakeProvider
let backend: FakeBackend
let manager: PlaybackManager
let ledger: ConnectionLedger

function build() {
  ledger = new ConnectionLedger(() => limits, backend.decoders, Date.now, 5)
  manager = new PlaybackManager(provider, backend, ledger)
}

beforeEach(() => {
  limits = { max: 2, reserved: 0, previews: true }
  provider = new FakeProvider()
  backend = new FakeBackend()
  build()
})

describe('preview limits', () => {
  it('previews beside the main player when two connections are allowed', async () => {
    await manager.play(a)
    await settle(20)
    await manager.startPreview(b, host)
    await settle(20)
    expect(manager.main.phase).toBe('playing')
    expect(manager.preview).toMatchObject({ channel: 'b', playing: true })
    expect(provider.live.size).toBe(2)
    expect(backend.opened[1].media.calls).toContain('sound 0 true')
  })

  it('refuses a preview that would exceed the limit', async () => {
    limits.max = 1
    await manager.play(a)
    await settle(20)
    await manager.startPreview(b, host)
    expect(manager.preview.refusal).toBe('busy')
    expect(provider.peak).toBe(1)
  })

  it('keeps reserved connections free for other devices', async () => {
    limits.reserved = 1
    await manager.play(a)
    await settle(20)
    await manager.startPreview(b, host)
    expect(manager.preview.refusal).toBe('busy')
    await manager.stop()
    await manager.startPreview(b, host)
    await settle(20)
    expect(manager.preview.playing).toBe(true)
  })

  it('never previews when turned off or when the device has one decoder', async () => {
    limits.previews = false
    await manager.startPreview(b, host)
    expect(manager.preview.refusal).toBe('off')
    limits.previews = true
    backend.decoders = 1
    build()
    await manager.play(a)
    await settle(20)
    await manager.startPreview(b, host)
    expect(manager.preview.refusal).toBe('device')
  })

  it('stops the old preview before starting the next', async () => {
    await manager.startPreview(a, host)
    await settle(20)
    void manager.startPreview(b, host)
    await settle()
    expect(backend.opened[0].media.calls).toContain('close')
    expect([...provider.live.values()]).toEqual(['b'])
    expect(provider.peak).toBe(1)
  })

  it('stops a preview that is still connecting', async () => {
    provider.openMs = 40
    void manager.startPreview(a, host)
    await settle(5)
    await manager.stopPreview()
    await settle(60)
    expect(provider.live.size).toBe(0)
    expect(backend.opened).toHaveLength(0)
  })
})

describe('main player', () => {
  it('turns a running preview into the main player without reconnecting', async () => {
    await manager.startPreview(a, host)
    await settle(20)
    manager.sound(0.5, false)
    await manager.play(a)
    expect(manager.main).toMatchObject({ phase: 'playing', channel: 'a' })
    expect(provider.total).toBe(1)
    expect(backend.opened[0].media.calls).toContain('sound 0.5 false')
    expect(ledger.open('p', 'main')).toBe(1)
  })

  it('takes over from a preview on a single connection account', async () => {
    limits.max = 1
    await manager.startPreview(b, host)
    await settle(20)
    await manager.play(a)
    await settle()
    expect(manager.main.phase).toBe('playing')
    expect(provider.peak).toBe(1)
  })

  it('retries a limit error once, then explains it', async () => {
    vi.useFakeTimers()
    provider.fail = () => new StreamFailure('limit', 'In use')
    void manager.play(a)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(manager.main).toMatchObject({ phase: 'failed', error: { kind: 'limit' } })
    expect(provider.total).toBe(2)
    expect(provider.live.size).toBe(0)
    provider.fail = () => null
    void manager.retry()
    await vi.advanceTimersByTimeAsync(1000)
    expect(manager.main.phase).toBe('playing')
    vi.useRealTimers()
  })

  it('reconnects after a dropped stream and gives up eventually', async () => {
    vi.useFakeTimers()
    void manager.play(a)
    await vi.advanceTimersByTimeAsync(50)
    backend.opened[0].events.failed(new StreamFailure('server', 'dropped'))
    expect(manager.main.phase).toBe('retrying')
    await vi.advanceTimersByTimeAsync(2000)
    expect(manager.main.phase).toBe('playing')
    provider.fail = () => new StreamFailure('server', 'down')
    backend.opened[1].events.failed(new StreamFailure('server', 'dropped'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(manager.main.phase).toBe('failed')
    vi.useRealTimers()
  })

  it('asks for conversion when the format is refused, once', async () => {
    const asked: (boolean | undefined)[] = []
    provider.fail = (_, options) => { asked.push(options.convert); return new StreamFailure('format', 'nope') }
    await manager.play(a)
    await settle()
    expect(asked).toEqual([undefined, true])
    expect(manager.main.error?.kind).toBe('format')
  })

  it('ignores the slow start of a channel that was skipped', async () => {
    provider.openMs = 30
    void manager.play(a)
    await settle(5)
    void manager.play(b)
    await settle(150)
    expect(manager.main).toMatchObject({ channel: 'b', phase: 'playing' })
    expect([...provider.live.values()]).toEqual(['b'])
  })
})

describe('devices with two players', () => {
  // As on webOS: even attempts use the TV's own player, odd ones the fallback.
  const player = (o: OpenOptions) => ((o.first ?? 0) + (o.attempt ?? 0)) % 2
  const refuse = () => new StreamFailure('format', "This device can't play the channel's video format.")
  let used: number[]
  beforeEach(() => { backend.converts = false; used = [] })

  it('moves a preview on to the player that works, and starts there next time', async () => {
    provider.fail = (_, o) => { used.push(player(o)); return player(o) === 0 ? refuse() : null }
    await manager.startPreview(a, host)
    await settle()
    expect(manager.preview).toMatchObject({ channel: 'a', playing: true })
    expect(used).toEqual([0, 1])
    await manager.play(b)
    await settle()
    expect(manager.main.phase).toBe('playing')
    expect(used).toEqual([0, 1, 1])
    expect(provider.peak).toBe(1)
  })

  it('keeps preferring the first player once it has worked', async () => {
    provider.fail = (channel, o) => { used.push(player(o)); return channel === 'b' && player(o) === 0 ? refuse() : null }
    for (const target of [a, b, a]) {
      await manager.play(target)
      await settle()
      expect(manager.main.phase).toBe('playing')
    }
    expect(used).toEqual([0, 0, 1, 0])
  })

  it('reconnects a dropped stream on the player it was using', async () => {
    provider.fail = (_, o) => { used.push(player(o)); return player(o) === 0 ? refuse() : null }
    await manager.play(a)
    await settle()
    backend.opened[0].events.failed(new StreamFailure('server', 'The stream ended.'))
    await settle(1200)
    expect(manager.main.phase).toBe('playing')
    expect(used).toEqual([0, 1, 1])
  })
})

describe('sharing the account with other devices', () => {
  it('pauses previews after a limit error and says so once', async () => {
    const told = vi.fn()
    manager.onlimit = told
    provider.fail = () => new StreamFailure('limit', 'In use')
    await manager.startPreview(a, host)
    await settle(20)
    expect(manager.preview.refusal).toBe('paused')
    await manager.startPreview(b, host)
    expect(manager.preview.refusal).toBe('paused')
    expect(provider.total).toBe(1)
    expect(told).toHaveBeenCalledTimes(1)
  })
})

describe('under random use', () => {
  it.each([1, 2, 3])('never opens more than %i connections', async (max) => {
    limits.max = max
    // Deterministic pseudo-random sequence, so a failure can be replayed.
    let seed = max * 7919
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    provider.fail = () => (random(9) === 0 ? new StreamFailure(random(2) ? 'server' : 'missing', 'x') : null)
    const channels = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, provider: 'p' }))
    for (let step = 0; step < 400; step++) {
      provider.openMs = random(8)
      provider.closeMs = random(8)
      const channel = channels[random(6)]
      const action = random(8)
      if (action < 4) void manager.startPreview(channel, host)
      else if (action < 5) void manager.stopPreview()
      else if (action < 7) void manager.play(channel)
      else void manager.stop()
      if (random(3) === 0) await settle(random(12))
      expect(provider.live.size).toBeLessThanOrEqual(max)
    }
    expect(provider.peak).toBeLessThanOrEqual(max)
    await Promise.all([manager.stop(), manager.stopPreview()])
    await settle(100)
    expect(provider.live.size).toBe(0)
    expect(ledger.open('p')).toBe(0)
  }, 30_000)
})
