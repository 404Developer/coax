import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Demux } from '../../ui/src/playback/ts'
import { piece, tables } from './mux'

const relay = createRequire(import.meta.url)('../../apps/webos/service/relay.js') as (port?: number, patience?: { quiet: number; rejoin: number[]; settled: number }) => { server: Server; key: string }

const listen = (server: Server) => new Promise<string>((ready) => server.listen(0, '127.0.0.1', () => ready(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))

const PICTURE = [0, 0, 0, 1, 0x67, 0x64, 0, 0x28, 0xac, 0, 0, 1, 0x68, 0xee, 0, 0, 1, 0x65, 0x88, 0x84, ...Array(300).fill(9)]
const SOUND = [0xff, 0xf1, 0x4c, 0x80, 0x0d, 0x5f, 0xfc, ...Array(99).fill(7)]

/** Ten pictures and pieces of sound a second, with the sound's clock behind by `late`. */
function channel(seconds: number, late: (at: number) => number, from = 0) {
  const out = tables([[0x1b, 0x101], [0x0f, 0x102]])
  for (let i = from * 10; i < (from + seconds) * 10; i++) out.push(...piece(0x101, 200 + i / 10, PICTURE), ...piece(0x102, 200 + i / 10 - late(i / 10), SOUND, true))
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
  /** What the next connections get. After that the source says no. */
  let later: (Buffer | number)[]
  let asked: number
  let open: number
  let most: number
  let source: Server
  let ours: ReturnType<typeof relay>
  let origin: string
  let base: string

  beforeEach(async () => {
    later = []
    asked = open = most = 0
    source = createServer((_, answer) => {
      const what = asked++ ? later.shift() ?? 403 : body
      if (typeof what === 'number') return void answer.writeHead(what).end()
      most = Math.max(most, ++open)
      answer.on('close', () => open--)
      // In pieces that don't end where packets do.
      for (let i = 0; i < what.length; i += 4999) answer.write(what.subarray(i, i + 4999))
      // An empty end stands for a source that just goes quiet.
      if (later[0] !== 0) answer.end()
      else later.shift()
    })
    ours = relay(undefined, { quiet: 300, rejoin: [20, 40, 80], settled: 60000 })
    origin = await listen(source)
    base = `${await listen(ours.server)}/${ours.key}`
  })
  afterEach(() => { source.close(); ours.server.close() })

  async function through(type: string) {
    asked = 0
    const id = await (await fetch(base, { method: 'POST', body: JSON.stringify({ url: `${origin}/live`, type }) })).text()
    const got = Buffer.from(await (await fetch(`${base}/${id}`)).arrayBuffer())
    return Object.assign(got, { joins: ((await (await fetch(`${base}/${id}/facts`)).json()) as { joins: number }).joins })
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

  it('keeps what a source says when it refuses, and forgets it once it plays', async () => {
    const page = '<!DOCTYPE html><title>Maintenance in Progress</title>'
    let up = false
    const moody = createServer((_, answer) => (up ? answer.end('fine') : answer.writeHead(503, { 'Content-Encoding': 'gzip' }).end(gzipSync(page + ' '.repeat(9000)))))
    await new Promise<void>((ready) => moody.listen(0, '127.0.0.1', ready))
    const id = await (await fetch(base, { method: 'POST', body: JSON.stringify({ url: `http://127.0.0.1:${(moody.address() as AddressInfo).port}/`, type: 'video/mp2t' }) })).text()
    const status = async () => (await (await fetch(`${base}/${id}/status`)).json()) as { status: number; said: string }
    expect(await status()).toEqual({ status: 0, said: '' })
    expect((await fetch(`${base}/${id}`)).status).toBe(503)
    expect(await status()).toMatchObject({ status: 503, said: expect.stringContaining('Maintenance in Progress') })
    up = true
    await (await fetch(`${base}/${id}`)).arrayBuffer()
    expect(await status()).toEqual({ status: 200, said: '' })
    moody.close()
  })

  it('joins a source again that broke off, and makes one stream of the two', async () => {
    for (const how of ['ends', 'goes quiet']) {
      body = channel(10, () => 0.1)
      // Once it isn't back yet, and then it starts a little before where it was.
      later = [...(how === 'ends' ? [] : [0]), 503, channel(10, () => 0.1, 8)]
      const got = await through('video/mp2t')
      const times: number[] = []
      new Demux({ found() {}, picture: (p) => { times.push(p.pts) }, sound() {} }).feed(got)
      expect(times.length, how).toBeGreaterThan(195)
      expect(Math.max(...times.slice(1).map((t, i) => t - times[i])), how).toBeLessThan(0.3)
      expect(Math.min(...times.slice(1).map((t, i) => t - times[i])), how).toBeGreaterThan(0)
      expect(Math.abs(gaps(got).last)).toBeLessThan(0.5)
      expect(got.joins).toBe(1)
      // The first, the one that wasn't back, the good one, and the refusal at the end.
      expect(asked).toBe(4)
      expect(most).toBe(1)
    }
  })

  it('never asks again after a refusal, and gives up on a source that stays away', async () => {
    body = channel(3, () => 0.1)
    await through('video/mp2t')
    expect(asked).toBe(2)
    later = [502, 502, 502, 502, 502]
    await through('video/mp2t')
    expect(asked).toBe(4)
  })

  it('leaves anything else alone, however short', async () => {
    for (const text of ['no', '#EXTM3U\n'.repeat(400)]) {
      body = Buffer.from(text)
      expect((await through('video/mp2t')).toString()).toBe(text)
      expect(asked).toBe(1)
      expect((await through('text/plain')).toString()).toBe(text)
    }
  })
})
