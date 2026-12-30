import { createSocket, type Socket } from 'node:dgram'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Giver, PairDesk, type CallerEvent, type CallerLine, type Code, type Device, type GivingLine } from '../../ui/src/pair'

/** The core without its protection: the typed code is the message. */
const names: Record<string, string> = { a: 'Harbour', b: 'Lane' }
const giving = async <T,>(method: string, params?: object) => {
  const { code, sources, done } = params as { code: string; sources: string[]; done: string }
  return (method === 'pair.give' ? { answer: code, sealed: sources.join() } : JSON.parse(done)) as T
}

/** Records what a sender hears. */
class Seen {
  devices: Device[] = []
  over: string[] = []
  problems: string[] = []
  found = (device: Device) => void this.devices.push(device)
  ended = (id: string) => void this.over.push(id)
  problem = (message: string) => void this.problems.push(message)
}

describe('a TV that sends', () => {
  const line = {
    name: 'Den', opened: [] as unknown[], said: [] as [number, Record<string, unknown>][], closed: [] as number[],
    on: (_: CallerEvent) => {},
    seek(on: (event: CallerEvent) => void) { this.on = on },
    rest() {},
    open(...at: unknown[]) { this.opened.push(at) },
    send(id: number, text: string) { this.said.push([id, JSON.parse(text)]) },
    close(id: number) { this.closed.push(id) },
  }
  let giver: Giver
  let seen: Seen
  const hears = async (id: number, said: object | string, type: CallerEvent['type'] = 'line') => {
    line.on({ type, id, line: typeof said === 'string' ? said : JSON.stringify(said) })
    await vi.advanceTimersByTimeAsync(0)
  }
  const answers = (said: object, address = '10.0.0.5') => hears(0, `${address} ${JSON.stringify({ coax: 'coax-pair-1', id: 'd1', name: 'Attic', port: 4000, ...said })}`, 'found')
  /** Up to the code on the other screen. */
  const talk = async () => {
    await answers({})
    const connected = giver.connect('d1')
    await hears(-1, { offer: 'offer 1' })
    await connected
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    Object.assign(line, { opened: [], said: [], closed: [] })
    seen = new Seen()
    giver = new Giver(line as unknown as GivingLine, giving)
    await giver.search(seen)
  })
  afterEach(() => { vi.useRealTimers() })

  it('lists a device once, however often and strangely it answers', async () => {
    await answers({})
    await answers({ name: 'Other' })
    for (const odd of [{ coax: 'coax-pair-9', id: 'x' }, { id: '' }, { id: 7 }, { id: 'x', port: 0 }, { id: 'x', port: '70000' }]) await answers(odd)
    await hears(0, '10.0.0.5 nonsense', 'found')
    await answers({ id: 'd2', name: ' \u0007', computer: true })
    expect(seen.devices).toEqual([{ id: 'd1', name: 'Attic', address: '10.0.0.5', computer: false }, { id: 'd2', name: 'Computer', address: '10.0.0.5', computer: true }])
    for (let n = 0; n < 80; n++) await answers({ id: `many${n}` })
    expect(seen.devices).toHaveLength(50)
  })

  it('sends after a wrong code and a right one, and hangs up', async () => {
    await talk()
    expect(line.opened).toEqual([[-1, '10.0.0.5', 4000]])
    expect(line.said).toEqual([[-1, { hello: 1, name: 'Den' }]])
    const wrong = giver.send('111111', ['a']).catch((problem) => problem)
    await vi.advanceTimersByTimeAsync(0)
    await hears(-1, { offer: 'offer 2', wrong: true })
    expect(await wrong).toMatchObject({ wrong: true })
    const right = giver.send('222222', ['a', 'b'])
    await vi.advanceTimersByTimeAsync(0)
    await hears(-1, { done: '["Harbour","Lane"]' })
    expect(await right).toEqual(['Harbour', 'Lane'])
    expect(line.said.at(-1)).toEqual([-1, { answer: '222222', sealed: 'a,b' }])
    expect(line.closed).toEqual([-1])
  })

  it('uses the connection of a computer that called, and another way when that is dead', async () => {
    await hears(3, '10.0.0.9', 'from')
    await hears(3, { take: 1, id: 'pc', name: 'OFFICE-PC', computer: true })
    expect(seen.devices).toEqual([{ id: 'pc', name: 'OFFICE-PC', address: '10.0.0.9', computer: true }])
    const first = giver.connect('pc').catch((problem) => problem)
    await hears(3, '', 'close')
    expect((await first).message).toMatch(/couldn’t reach/)
    await answers({ id: 'pc' }, '10.0.0.9')
    const second = giver.connect('pc')
    await hears(-1, { offer: 'offer 1' })
    await second
    expect(line.opened).toEqual([[-1, '10.0.0.9', 4000]])
  })

  it('says why a device won’t, and gives up on one that says nothing', async () => {
    await answers({})
    for (const [said, why] of [[{ refused: 'busy' }, /already sending/], [{ refused: 'locked' }, /ten minutes/], [{}, /closed the connection/]] as const) {
      const asked = giver.connect('d1').catch((problem) => problem)
      await hears(-line.opened.length, said)
      expect((await asked).message).toMatch(why)
    }
    const silent = giver.connect('d1').catch((problem) => problem)
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await silent).message).toMatch(/couldn’t reach/)
    expect(line.closed).toEqual([-1, -2, -3, -4])
  })

  it('notices when the other side leaves or talks out of turn, and says nothing after stop', async () => {
    await talk()
    await hears(-1, '', 'close')
    expect(seen.over).toEqual(['d1'])
    const again = giver.connect('d1')
    await hears(-2, { offer: 'offer 1' })
    await again
    await hears(-2, { offer: 'unasked' })
    expect([seen.over, line.closed]).toEqual([['d1', 'd1'], [-2]])
    await expect(giver.send('111111', ['a'])).rejects.toThrow(/closed/)
    const late = giver.connect('d1').catch((problem) => problem)
    giver.stop()
    expect((await late).message).toMatch(/couldn’t reach/)
    expect(line.opened, 'no second try after stop').toHaveLength(3)
  })
})

describe('two TVs on one network', () => {
  type Service = { start(giving?: boolean): void; stop(): void; open(id: number, address: string, port: number): void; send(id: number, line: string): void; close(id: number): void }
  const pairing = createRequire(import.meta.url)('../../apps/webos/service/pair.js') as (tell: (event: CallerEvent) => void, port: number) => Service
  const ends: (() => void)[] = []
  afterEach(() => { for (const end of ends.splice(0)) end() })

  async function freePort() {
    const probe = createSocket('udp4')
    probe.bind(0)
    await once(probe, 'listening')
    const { port } = probe.address()
    probe.close()
    await once(probe, 'close')
    return port
  }
  function tv(port: number, name: string): CallerLine & GivingLine {
    let on = (_: CallerEvent) => {}
    const service = pairing((event) => on(event), port)
    ends.push(service.stop)
    return {
      ...service, name, rest: service.stop,
      listen(next) { on = next; service.start() },
      seek(next) { on = next; service.start(true) },
    }
  }

  it('find each other, and only the chosen source goes', async () => {
    const port = await freePort()
    let shown: Code | null = null
    let code = 100000
    const arrived: string[] = []
    const desk = new PairDesk(tv(port, 'Attic'), async <T,>(method: string, params?: object) => {
      if (method === 'pair.offer') return { code: String(++code), message: 'offer' } as T
      const { message, sealed } = params as { message: string; sealed: string }
      const sources = sealed.split(',').map((id) => ({ id, name: names[id], playlistChanged: true, guideChanged: true }))
      return (message === String(code) ? { sources, reply: JSON.stringify(sources.map((s) => s.name)) } : null) as T
    })
    desk.oncode = (next) => { shown = next }
    desk.onarrival = (sources, from) => arrived.push(`${sources.map((s) => s.name)} from ${from}`)
    desk.start()
    // The receiver has the port by then, as only one program on a computer can.
    await new Promise((later) => setTimeout(later, 100))

    const seen = new Seen()
    const giver = new Giver(tv(port, 'Den'), giving)
    await giver.search(seen)
    await vi.waitFor(() => expect(seen.devices).toHaveLength(1), 3000)
    expect(seen.devices[0]).toMatchObject({ name: 'LG TV', address: '127.0.0.1', computer: false })
    await giver.connect(seen.devices[0].id)
    expect(shown).toMatchObject({ computer: 'Den', code: '100001' })
    await expect(giver.send('999999', ['b'])).rejects.toMatchObject({ wrong: true })
    expect(await giver.send('100002', ['b'])).toEqual(['Lane'])
    await vi.waitFor(() => expect([arrived, shown]).toEqual([['Lane from Den'], null]))
    expect(seen.over).toEqual([])

    // Put aside in the middle: the code goes from the other screen.
    await giver.connect(seen.devices[0].id)
    expect(shown).not.toBeNull()
    giver.stop()
    await vi.waitFor(() => expect(shown).toBeNull())
  })

  it('lets a computer call that can’t be called itself', async () => {
    const port = await freePort()
    const seen = new Seen()
    const giver = new Giver(tv(port, 'Den'), giving)
    await giver.search(seen)
    const caller: Socket = createSocket('udp4')
    ends.push(() => caller.close())
    await new Promise((later) => setTimeout(later, 100))
    caller.send('coax-pair-1', port, '127.0.0.1')
    caller.send('coax-take-1', port, '127.0.0.1')
    const answer = JSON.parse(String((await once(caller, 'message'))[0])) as { coax: string; name: string; port: number }
    expect(answer).toMatchObject({ coax: 'coax-take-1', name: 'LG TV' })
    const pc = connect(answer.port, '127.0.0.1')
    ends.push(() => pc.destroy())
    pc.write('{"take":1,"id":"pc","name":"OFFICE-PC","computer":true}\n')
    await vi.waitFor(() => expect(seen.devices.map((d) => [d.name, d.computer])).toContainEqual(['OFFICE-PC', true]))
    const asked = giver.connect('pc')
    expect(JSON.parse(String((await once(pc, 'data'))[0]))).toEqual({ hello: 1, name: 'Den' })
    pc.write('{"offer":"x"}\n')
    await asked
    pc.destroy()
    await vi.waitFor(() => expect(seen.over).toEqual(['pc']))
  })
})
