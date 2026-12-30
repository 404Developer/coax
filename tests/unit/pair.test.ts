import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PairDesk, type Arrival, type CallerEvent, type CallerLine, type Code } from '../../ui/src/pair'

const source: Arrival = { id: 's1', name: 'Harbour', playlistChanged: true, guideChanged: true }

/** A TV whose core gives out codes 000001, 000002 and so on. */
class FakeTv implements CallerLine {
  said: Record<number, Record<string, unknown>[]> = {}
  closed: number[] = []
  listening = false
  codes = 0
  shown: Code | null = null
  arrived: string[] = []
  private on: (event: CallerEvent) => void = () => {}
  desk = new PairDesk(this, async <T,>(method: string, params?: object) => {
    if (method === 'pair.offer') return { code: String(++this.codes).padStart(6, '0'), message: `offer ${this.codes}` } as T
    // The real core compares keys; here the typed code is the message.
    const { message } = params as { message: string }
    return (message === this.shown?.code ? { sources: [source], reply: 'thanks' } : null) as T
  })

  constructor() {
    this.desk.oncode = (code) => { this.shown = code }
    this.desk.onarrival = (sources, computer) => this.arrived.push(`${sources.map((s) => s.name)} from ${computer}`)
    this.desk.start()
  }
  listen(on: (event: CallerEvent) => void) { this.listening = true; this.on = on }
  rest() { this.listening = false }
  send(id: number, line: string) { (this.said[id] ??= []).push(JSON.parse(line)) }
  close(id: number) { this.closed.push(id) }

  async hears(id: number, line: object | string) {
    this.on({ type: 'line', id, line: typeof line === 'string' ? line : JSON.stringify(line) })
    await vi.advanceTimersByTimeAsync(0)
  }
  async hangsUp(id: number) {
    this.on({ type: 'close', id })
    await vi.advanceTimersByTimeAsync(0)
  }
  hello = (id: number, name = 'OFFICE-PC') => this.hears(id, { hello: 1, name })
  types = (id: number, code: string) => this.hears(id, { answer: code, sealed: 'x' })
}

describe('a TV that a computer calls', () => {
  let tv: FakeTv
  beforeEach(() => { vi.useFakeTimers(); tv = new FakeTv() })
  afterEach(() => { vi.useRealTimers() })

  it('shows a code, takes the sources and hangs up', async () => {
    await tv.hello(1)
    expect(tv.shown).toEqual({ computer: 'OFFICE-PC', code: '000001', wrong: false })
    expect(JSON.stringify(tv.said), 'the code stays on the screen').not.toContain('000001')
    await tv.types(1, '000001')
    expect(tv.said[1]).toEqual([{ offer: 'offer 1', wrong: false }, { done: 'thanks' }])
    expect([tv.shown, tv.closed, tv.arrived]).toEqual([null, [1], ['Harbour from OFFICE-PC']])
  })

  it('shows a new code after a wrong one', async () => {
    await tv.hello(1)
    await tv.types(1, '999999')
    expect(tv.shown).toEqual({ computer: 'OFFICE-PC', code: '000002', wrong: true })
    await tv.types(1, '000001')
    expect(tv.arrived, 'the old code is spent').toEqual([])
    await tv.types(1, '000003')
    expect(tv.arrived).toHaveLength(1)
  })

  it('stops guessing, also across new calls, and recovers later', async () => {
    for (let id = 1; id <= 5; id++) { await tv.hello(id); await tv.types(id, '999999'); await tv.hangsUp(id) }
    expect(tv.said[5].pop()).toEqual({ refused: 'locked' })
    await tv.hello(6)
    expect([tv.said[6], tv.shown]).toEqual([[{ refused: 'locked' }], null])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await tv.hello(7)
    expect(tv.shown).not.toBeNull()
  })

  it('serves one computer at a time', async () => {
    await tv.hello(1)
    await tv.hello(2, 'OTHER')
    expect(tv.said[2]).toEqual([{ refused: 'busy' }])
    await tv.hangsUp(2)
    expect(tv.shown?.computer).toBe('OFFICE-PC')
    await tv.types(3, '000001')
    expect([tv.arrived, tv.closed]).toEqual([[], [2, 3]])
  })

  it('takes the code away when the computer leaves, the viewer declines, time passes or the app is put aside', async () => {
    const ends = [() => tv.hangsUp(1), async () => tv.desk.dismiss(), () => vi.advanceTimersByTimeAsync(5 * 60_000), async () => tv.desk.stop()]
    for (const end of ends) {
      await tv.hello(1)
      expect(tv.shown).not.toBeNull()
      await end()
      expect(tv.shown).toBeNull()
      await tv.types(1, String(tv.codes).padStart(6, '0'))
      expect(tv.arrived).toEqual([])
    }
    expect(tv.listening).toBe(false)
  })

  it('hangs up on nonsense and carries on', async () => {
    for (const [i, junk] of ['', '{', '[]', '7', 'null', '{"answer":5}'].entries()) await tv.hears(i + 10, junk)
    expect(tv.closed).toEqual([10, 11, 12, 13, 14, 15])
    await tv.hello(1, '   ')
    expect(tv.shown?.computer).toBe('Another device')
  })
})
