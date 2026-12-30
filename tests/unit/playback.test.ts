import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Cushion, Silence } from '../../ui/src/playback/cushion'
import { ConnectionLedger, type Role, type SourceLimits } from '../../ui/src/playback/ledger'
import { PlaybackManager, type Backend, type Media, type MediaEvents } from '../../ui/src/playback/manager'
import { split } from '../../ui/src/playback/wall'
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

/** Last pictures on screen, by the stream they came from. */
let stills: Set<string>

class FakeBackend implements Backend {
  decoders = 9
  converts = true
  opened: { stream: OpenedStream; role: string; events: MediaEvents; media: Media & { calls: string[] } }[] = []
  startMs = 3
  open(stream: OpenedStream, role: Role, events: MediaEvents) {
    const calls: string[] = []
    const note = (name: string) => (...args: unknown[]) => void calls.push([name, ...args.map(String)].join(' '))
    const media = {
      calls, attach: (_: unknown, layout: string) => note('attach')(layout), sound: note('sound'), play: note('play'),
      pause: note('pause'), seek: note('seek'), live: note('live'), select: note('select'), close: note('close'),
      stats: () => ({ player: 'fake' }),
      still: () => {
        note('still')()
        stills.add(stream.token)
        return { attach: note('attach still'), close: () => stills.delete(stream.token) }
      },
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
  stills = new Set()
  build()
})

afterEach(() => { vi.useRealTimers() })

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

  it('gives up on a channel that never starts', async () => {
    vi.useFakeTimers()
    provider.fail = () => new StreamFailure('server', 'down')
    void manager.play(a)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(manager.main.phase).toBe('failed')
    expect(provider.total).toBe(5)
  })

  it('asks for conversion when the format is refused, once', async () => {
    const asked: (boolean | undefined)[] = []
    provider.fail = (_, options) => { asked.push(options.convert); return new StreamFailure('format', 'nope') }
    await manager.play(a)
    await settle()
    expect(asked).toEqual([undefined, true])
    expect(manager.main.error?.kind).toBe('format')
  })

  it('passes on why the player refused, and keeps the reason for the conversion', async () => {
    const asked: OpenOptions[] = []
    const open = provider.open.bind(provider)
    provider.open = async (channel, options, signal) => {
      asked.push(options)
      const opened = await open(channel, options, signal)
      return options.convert ? { ...opened, converted: 'Converted for this PC', why: `Because: ${options.reason}` } : opened
    }
    backend.startMs = 1000
    void manager.play(a)
    await settle(20)
    expect(manager.main.why).toBeUndefined()
    backend.startMs = 3
    backend.opened[0].events.failed(new StreamFailure('format', 'nope', 'no picture'))
    await settle()
    expect(asked.map((o) => [o.convert, o.reason])).toEqual([[undefined, undefined], [true, 'no picture']])
    expect(manager.main).toMatchObject({ phase: 'playing', converted: 'Converted for this PC', why: 'Because: no picture' })
    // The next channel starts with a clean slate.
    await manager.play(b)
    await settle()
    expect(manager.main.converted).toBeUndefined()
    expect(manager.main.why).toBeUndefined()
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

describe('a channel that breaks off', () => {
  const broke = (kind: StreamFailure['kind'] = 'server') => new StreamFailure(kind, 'dropped')
  const latest = () => backend.opened[backend.opened.length - 1]
  beforeEach(async () => {
    vi.useFakeTimers()
    void manager.play(a)
    await vi.advanceTimersByTimeAsync(50)
  })

  it('keeps its last picture up until it is back', async () => {
    manager.attach(1, host, 'cover')
    latest().events.failed(broke())
    expect(manager.main.phase).toBe('retrying')
    expect([...stills]).toEqual(['a#1'])
    await vi.advanceTimersByTimeAsync(2000)
    // Taken before the player closed, and shown where that was.
    const { calls } = backend.opened[0].media
    expect(calls.indexOf('still')).toBeLessThan(calls.indexOf('close'))
    expect(calls.some((c) => c.startsWith('attach still'))).toBe(true)
    expect(manager.main.phase).toBe('playing')
    expect(stills.size).toBe(0)
    expect(provider.peak).toBe(1)
    expect((await manager.info())?.reconnects).toBe(1)
  })

  it('takes the picture down when the viewer moves on, or after half a minute', async () => {
    latest().events.failed(broke())
    void manager.play(b)
    expect(stills.size).toBe(0)
    await vi.advanceTimersByTimeAsync(1000)
    provider.fail = () => broke()
    latest().events.failed(broke())
    await vi.advanceTimersByTimeAsync(29_000)
    expect(stills.size).toBe(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(stills.size).toBe(0)
    void manager.stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(provider.live.size).toBe(0)
    expect(manager.main.phase).toBe('idle')
  })

  it('keeps trying, less and less often, until it is back', async () => {
    const asked: (boolean | undefined)[] = []
    provider.fail = (_, options) => { asked.push(options.spare); return broke() }
    latest().events.failed(broke())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(manager.main).toMatchObject({ phase: 'retrying', away: false })
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(manager.main).toMatchObject({ phase: 'retrying', away: true })
    expect(provider.total).toBeLessThan(30)
    // Every other time by another form of the link, but not at first.
    expect(asked.slice(0, 6)).toEqual([false, false, true, false, true, false])
    provider.fail = () => null
    await vi.advanceTimersByTimeAsync(61_000)
    expect(manager.main).toMatchObject({ phase: 'playing', away: false })
  })

  it('waits longer when it keeps breaking off at once, and starts over once it has settled', async () => {
    const pauses: number[] = []
    for (const lasts of [100, 100, 100, 20_000, 100]) {
      await vi.advanceTimersByTimeAsync(lasts)
      const { total } = provider
      const from = Date.now()
      latest().events.failed(broke())
      while (provider.total === total) await vi.advanceTimersByTimeAsync(100)
      pauses.push(Math.round((Date.now() - from) / 500) / 2)
      await vi.advanceTimersByTimeAsync(20)
    }
    expect(pauses).toEqual([1, 2.5, 5, 1, 2.5])
  })

  it('asks a source that refuses only once more', async () => {
    provider.fail = () => broke('limit')
    latest().events.failed(broke())
    await vi.advanceTimersByTimeAsync(120_000)
    expect(manager.main).toMatchObject({ phase: 'failed', error: { kind: 'limit' } })
    expect(provider.total).toBe(3)
    expect(stills.size).toBe(0)
  })

  it('stops at once when the login is refused', async () => {
    provider.fail = () => broke('auth')
    latest().events.failed(broke())
    await vi.advanceTimersByTimeAsync(120_000)
    expect(manager.main.error?.kind).toBe('auth')
    expect(provider.total).toBe(2)
  })

  it('goes on at once when the network is back', async () => {
    provider.fail = () => broke('offline')
    latest().events.failed(broke('offline'))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(manager.main.phase).toBe('retrying')
    provider.fail = () => null
    manager.online()
    await vi.advanceTimersByTimeAsync(50)
    expect(manager.main.phase).toBe('playing')
    // Also for one that had been given up on.
    provider.fail = () => broke('offline')
    void manager.play(b)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(manager.main).toMatchObject({ phase: 'failed', error: { kind: 'offline' } })
    provider.fail = () => null
    manager.online()
    await vi.advanceTimersByTimeAsync(50)
    expect(manager.main).toMatchObject({ channel: 'b', phase: 'playing', error: null })
  })

  it('counts how often it ran dry, but not a pause', async () => {
    const { events } = latest()
    events.state({ buffering: true })
    events.state({ buffering: true })
    events.state({ buffering: false })
    events.state({ paused: true })
    events.state({ buffering: true })
    expect((await manager.info())?.dries).toBe(1)
  })
})

describe('the cushion', () => {
  it('grows each time a channel runs dry, and shrinks when that stays away', () => {
    let at = 0
    const make = () => new Cushion('bumpy', () => at)
    expect(make().size).toBe(0)
    const sizes = Array.from({ length: 6 }, () => { make().dry(); return make().size })
    expect(sizes).toEqual([2, 4, 6, 8, 8, 8])
    at += 25 * 60_000
    expect(make().size).toBe(4)
    make().dry()
    expect(make().size).toBe(6)
    at += 60 * 60_000
    expect(make().size).toBe(0)
    expect(new Cushion('calm', () => at).size).toBe(0)
  })

  it('covers the longest silence of the source, before it ever runs dry', () => {
    let at = 0
    const cushion = new Cushion('quiet', () => at)
    // As data normally comes: nothing to prepare for.
    cushion.silence(0.6)
    expect(cushion.size).toBe(0)
    cushion.silence(4.2)
    expect(cushion.size).toBe(5)
    cushion.silence(2)
    expect(cushion.size).toBe(5)
    cushion.dry()
    expect(cushion.size).toBe(5)
    cushion.silence(40)
    expect(cushion.size).toBe(10)
    at += 11 * 60_000
    expect(cushion.size).toBe(0)
    const silence = new Silence()
    expect([[5, 0], [6, 500], [6, 1000], [6, 3500], [7, 4000], [8, 4500]].map(([end, now]) => silence.ended(end, now))).toEqual([0, 0.5, 0, 0, 3.5, 0.5])
  })
})

describe('a device that is only sure of one video', () => {
  beforeEach(() => {
    backend = Object.assign(new FakeBackend(), { decoders: 1, together: 2, converts: false })
    limits = { max: 4, reserved: 0, previews: true }
    ledger = new ConnectionLedger(() => limits, 1, Date.now, 5, 2)
    manager = new PlaybackManager(provider, backend, ledger)
  })

  it('offers two channels, but no previews beside one', async () => {
    expect(manager.capacity).toBe(2)
    await manager.play(a)
    await settle()
    await manager.startPreview(b, host)
    await settle()
    expect(manager.preview).toMatchObject({ playing: false, refusal: 'device' })
    await manager.arrange([a, b], 'a')
    await settle()
    expect(manager.tiles.map((t) => [t.channel, t.phase])).toEqual([['a', 'playing'], ['b', 'playing']])
  })

  it('still closes one channel before it opens the next', async () => {
    provider.closeMs = 40
    await manager.play(a)
    await settle()
    await manager.play(b)
    await settle()
    expect(manager.main).toMatchObject({ channel: 'b', phase: 'playing' })
    expect(provider.peak).toBe(1)
  })

  it('says so when the second channel fails with every player, and keeps the first', async () => {
    provider.fail = (channel) => (channel === 'b' ? new StreamFailure('format', "This device can't play the channel's video format.") : null)
    await manager.arrange([a, b], 'a')
    await settle(150)
    expect(manager.tiles[0]).toMatchObject({ channel: 'a', phase: 'playing' })
    expect(manager.tiles[1]).toMatchObject({ channel: 'b', phase: 'failed', error: { message: "This device couldn't show another channel at the same time." } })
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

describe('several channels at once', () => {
  const many = (n: number, provider = 'p') => Array.from({ length: n }, (_, i) => ({ id: `${provider}${i + 1}`, provider }))
  /** Which channels can be heard, going by the last thing each player was told. */
  const heard = () => backend.opened
    .filter(({ media }) => !media.calls.includes('close') && !media.calls.filter((c) => c.startsWith('sound')).pop()!.endsWith('true'))
    .map(({ stream }) => stream.token.split('#')[0])

  beforeEach(() => { limits.max = 0 })

  it('plays eight, and only the one in front is heard', async () => {
    await manager.arrange(many(8))
    await settle(20)
    expect(manager.tiles.map((t) => t.phase)).toEqual(Array(8).fill('playing'))
    expect(provider.live.size).toBe(8)
    expect(heard()).toEqual(['p1'])
    manager.focus(manager.tiles[4].id)
    expect(manager.main.channel).toBe('p5')
    expect(heard()).toEqual(['p5'])
    manager.sound(0.4, true)
    expect(heard()).toEqual([])
    manager.sound(0.4, false)
    expect(heard()).toEqual(['p5'])
  })

  it('silences one before another is heard', async () => {
    await manager.arrange(many(2))
    await settle(20)
    const order: string[] = []
    for (const { stream, media } of backend.opened) media.sound = (volume, muted) => void order.push(`${stream.token.split('#')[0]} ${muted ? 'off' : volume}`)
    manager.focus(manager.tiles[1].id)
    expect(order).toEqual(['p1 off', 'p2 1'])
  })

  it('never shows more than the device can', async () => {
    backend.decoders = 3
    build()
    await manager.arrange(many(6))
    await settle(20)
    expect(manager.tiles).toHaveLength(3)
    expect(provider.peak).toBe(3)
  })

  it('keeps the streams of channels that stay', async () => {
    await manager.arrange(many(3))
    await settle(20)
    const [, two] = manager.tiles
    await manager.arrange([many(3)[1], { id: 'new', provider: 'p' }], 'p2')
    await settle(20)
    expect(manager.tiles.map((t) => t.channel)).toEqual(['p2', 'new'])
    expect(manager.tiles[0].id).toBe(two.id)
    expect(manager.frontId).toBe(two.id)
    expect(provider.total).toBe(4)
    expect([...provider.live.values()].sort()).toEqual(['new', 'p2'])
    expect(heard()).toEqual(['p2'])
  })

  it('swaps only the channel in front', async () => {
    await manager.arrange(many(3))
    await settle(20)
    manager.focus(manager.tiles[1].id)
    await manager.play({ id: 'x', provider: 'p' })
    await settle(20)
    expect(manager.tiles.map((t) => t.channel)).toEqual(['p1', 'x', 'p3'])
    expect(heard()).toEqual(['x'])
    // One that is already there gets the ring instead of a second stream.
    await manager.play(many(3)[2])
    expect(manager.main.channel).toBe('p3')
    expect(provider.total).toBe(4)
  })

  it('says when the source has no streams left for another', async () => {
    vi.useFakeTimers()
    build()
    limits.max = 2
    void manager.arrange(many(3))
    await vi.advanceTimersByTimeAsync(6000)
    expect(manager.tiles.map((t) => t.phase)).toEqual(['playing', 'playing', 'failed'])
    expect(manager.tiles[2].error?.message).toMatch(/allows 2 streams at once/)
    expect(provider.peak).toBe(2)
    vi.useRealTimers()
  })

  it('leaves the others alone when one fails', async () => {
    provider.fail = (channel) => (channel === 'p2' ? new StreamFailure('missing', 'Not there') : null)
    await manager.arrange(many(3))
    await settle(20)
    expect(manager.tiles.map((t) => t.phase)).toEqual(['playing', 'failed', 'playing'])
  })

  it('closes everything on stop', async () => {
    await manager.arrange(many(5))
    await settle(20)
    await manager.stop()
    expect(provider.live.size).toBe(0)
    expect(manager.tiles).toHaveLength(1)
    expect(manager.main).toMatchObject({ phase: 'idle', channel: null })
  })

  it('stays within every limit whatever is pressed', async () => {
    let seed = 7
    const random = (n: number) => ((seed = (seed * 16807) % 2147483647) % n)
    limits.max = 3
    const channels = many(9)
    for (let i = 0; i < 160; i++) {
      const act = random(6)
      if (act === 0) void manager.arrange(channels.filter(() => random(3) === 0).slice(0, 5))
      else if (act === 1) void manager.play(channels[random(9)])
      else if (act === 2) manager.focus(manager.tiles[random(manager.tiles.length)].id)
      else if (act === 3) void manager.startPreview(channels[random(9)], host)
      else if (act === 4) void manager.stopPreview()
      else if (random(4) === 0) void manager.stop()
      await settle(random(7))
      expect(provider.live.size).toBeLessThanOrEqual(3)
      expect(heard().length).toBeLessThanOrEqual(1)
    }
    await Promise.all([manager.stopPreview(), manager.stop()])
    await settle()
    expect(provider.live.size).toBe(0)
    expect(provider.peak).toBeLessThanOrEqual(3)
    expect(ledger.open('p')).toBe(0)
  })
})

describe('sound in previews', () => {
  it('is heard while nothing else plays, and gives way to a channel', async () => {
    await manager.startPreview(a, host)
    await settle(20)
    const last = (i: number) => backend.opened[i].media.calls.filter((c) => c.startsWith('sound')).pop()
    expect(last(0)).toBe('sound 1 false')
    await manager.play(b)
    await settle(20)
    await manager.startPreview(a, host)
    await settle(20)
    expect(last(2)).toBe('sound 0 true')
    // The channel stops, and the preview gets its voice back.
    await manager.stop()
    expect(last(2)).toBe('sound 1 false')
  })

  it('can be turned off', async () => {
    manager.previewSound = false
    await manager.startPreview(a, host)
    await settle(20)
    expect(backend.opened[0].media.calls).toContain('sound 0 true')
    expect(backend.opened[0].media.calls).not.toContain('sound 1 false')
  })
})

describe('sharing the screen', () => {
  it('makes every picture as large as it can be', () => {
    const shape = (n: number, ratio?: number) => {
      const parts = split(n, ratio)
      return [new Set(parts.map((p) => p.left.toFixed(3))).size, new Set(parts.map((p) => p.top.toFixed(3))).size, +parts[0].width.toFixed(3)]
    }
    expect(split(1)).toEqual([{ left: 0, top: 0, width: 1, height: 1 }])
    expect(shape(2)).toEqual([2, 1, 0.5])
    expect(shape(4)).toEqual([2, 2, 0.5])
    expect(shape(6)).toEqual([3, 2, 0.333])
    expect(split(8)[0].width).toBeCloseTo(1 / 3)
    // A very wide window holds them in one row.
    expect(shape(3, 48 / 9)).toEqual([3, 1, 0.333])
  })

  it('never overlaps or leaves the screen', () => {
    for (let n = 1; n <= 8; n++) for (const ratio of [1, 4 / 3, 16 / 9, 21 / 9, 32 / 9]) {
      const parts = split(n, ratio)
      expect(parts).toHaveLength(n)
      parts.forEach((p, i) => {
        expect(Math.min(p.left, p.top)).toBeGreaterThan(-1e-6)
        expect(Math.max(p.left + p.width, p.top + p.height)).toBeLessThan(1 + 1e-6)
        for (const q of parts.slice(i + 1)) {
          expect(p.left + p.width <= q.left + 1e-6 || q.left + q.width <= p.left + 1e-6 || p.top + p.height <= q.top + 1e-6 || q.top + q.height <= p.top + 1e-6).toBe(true)
        }
      })
    }
  })
})
