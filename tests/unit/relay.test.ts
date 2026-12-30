import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Demux } from '../../ui/src/playback/ts'
import { piece, tables } from './mux'

const relay = createRequire(import.meta.url)('../../apps/webos/service/relay.js') as (port?: number) => { server: Server; key: string }

const listen = (server: Server) => new Promise<string>((ready) => server.listen(0, '127.0.0.1', () => ready(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))

const PICTURE = [0, 0, 0, 1, 0x67, 0x64, 0, 0x28, 0xac, 0, 0, 1, 0x68, 0xee, 0, 0, 1, 0x65, 0x88, 0x84, ...Array(300).fill(9)]
const SOUND = [0xff, 0xf1, 0x4c, 0x80, 0x0d, 0x5f, 0xfc, ...Array(99).fill(7)]

/** Ten pictures and pieces of sound a second, with the sound's clock behind by `late`. */
function channel(seconds: number, late: (at: number) => number) {
  const out = tables([[0x1b, 0x101], [0x0f, 0x102]])
  for (let i = 0; i < seconds * 10; i++) out.push(...piece(0x101, 200 + i / 10, PICTURE), ...piece(0x102, 200 + i / 10 - late(i / 10), SOUND, true))
  return Buffer.from(out)
}

/** How far the sound's clock is behind the picture's: at most, and at the end. */
function gaps(data: Uint8Array) {
  const all: number[] = []
  let picture = NaN
  const demux = new Demux({ found() {}, picture: (p) => { picture = p.pts }, sound: (s) => { if (!Number.isNaN(picture)) all.push(picture - s.pts) } })
  demux.feed(data)
  return { most: Math.max(...all), last: all[all.length - 1], count: all.length }
}

describe("the TV's relay", () => {
  let body: Buffer
  let source: Server
  let ours: ReturnType<typeof relay>
  let origin: string
  let base: string

  beforeEach(async () => {
    source = createServer((_, answer) => {
      // In pieces that don't end where packets do.
      for (let i = 0; i < body.length; i += 4999) answer.write(body.subarray(i, i + 4999))
      answer.end()
    })
    ours = relay()
    origin = await listen(source)
    base = `${await listen(ours.server)}/${ours.key}`
  })
  afterEach(() => { source.close(); ours.server.close() })

  async function through(type: string) {
    const id = await (await fetch(base, { method: 'POST', body: JSON.stringify({ url: `${origin}/live`, type }) })).text()
    return Buffer.from(await (await fetch(`${base}/${id}`)).arrayBuffer())
  }

  it('brings sound back beside the picture when its clock is far behind and falling further', async () => {
    body = channel(20, (at) => 40 + 5 * Math.floor(at / 8))
    expect(gaps(body).most).toBeGreaterThan(45)
    const got = await through('video/mp2t')
    expect(got.length).toBe(body.length)
    expect(gaps(got).count).toBeGreaterThan(150)
    expect(Math.abs(gaps(got).last)).toBeLessThan(0.5)
  })

  it('leaves a healthy stream exactly as it is', async () => {
    body = channel(5, () => 0.1)
    expect((await through('video/mp2t')).equals(body)).toBe(true)
  })

  it('leaves anything else alone, however short', async () => {
    for (const text of ['no', '#EXTM3U\n'.repeat(400)]) {
      body = Buffer.from(text)
      expect((await through('video/mp2t')).toString()).toBe(text)
      expect((await through('text/plain')).toString()).toBe(text)
    }
  })
})
