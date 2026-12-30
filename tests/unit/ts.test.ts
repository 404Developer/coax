import { describe, expect, it } from 'vitest'
import { Demux, type Found, type Picture, type Sound } from '../../ui/src/playback/ts'
import { piece, tables } from './mux'

const SETS = [0, 0, 0, 1, 0x67, 0x64, 0, 0x28, 0xac, 0, 0, 1, 0x68, 0xee]
const IDR = [...SETS, 0, 0, 1, 0x65, 0x88, 0x84, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
/** First slice of a picture: number 0, then type 7 (stands alone) or 5 (needs others). */
const slice = (type: 5 | 7, needed = true) => [0, 0, 1, needed ? 0x41 : 0x01, type === 7 ? 0x88 : 0x98, 0x84, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const aac = (length: number, fill = 7) => [0xff, 0xf1, 0x4c, 0x80, (length + 7) >> 3, (((length + 7) & 7) << 5) | 0x1f, 0xfc, ...Array(length).fill(fill)]

function read(data: number[], step = 1000) {
  const got = { found: [] as Found[], pictures: [] as Picture[], sounds: [] as Sound[] }
  const demux = new Demux({ found: (w) => got.found.push(w), picture: (p) => got.pictures.push(p), sound: (s) => got.sounds.push(s) })
  for (let i = 0; i < data.length; i += step) demux.feed(Uint8Array.from(data.slice(i, i + step)))
  return got
}

describe('taking a stream apart', () => {
  it('finds the pictures, when they are due and which can be left out', () => {
    const got = read([...tables([[0x1b, 0x101]]), ...piece(0x101, 10, IDR), ...piece(0x101, 10.04, slice(5)), ...piece(0x101, 10.02, slice(5, false)), ...piece(0x101, 10.06, IDR)], 77)
    expect(got.found).toEqual([{ video: 'avc1.640028', audio: 'none' }])
    expect(got.pictures.map((p) => [+p.pts.toFixed(3), p.key, p.spare])).toEqual([[10, true, false], [10.04, false, false], [10.02, false, true]])
    expect([...got.pictures[0].data]).toEqual(IDR)
  })

  it('can begin at a picture that stands alone without being marked as a start', () => {
    const got = read([...tables([[0x1b, 0x101]]), ...piece(0x101, 1, [...SETS, ...slice(7)]), ...piece(0x101, 2, [...SETS, ...slice(5)]), ...piece(0x101, 3, IDR), ...piece(0x101, 4, IDR)])
    expect(got.pictures.map((p) => [p.key, p.open])).toEqual([[true, true], [false, false], [true, false]])
  })

  it('cuts sound into frames, also those that end in the next piece', () => {
    const frames = [...aac(300), ...aac(200), ...aac(250)]
    const got = read([...tables([[0x1b, 0x101], [0x0f, 0x102]]), ...piece(0x102, 5, frames.slice(0, 600), true), ...piece(0x102, 5 + 3072 / 48000, [...frames.slice(600), ...aac(100)], true)])
    expect(got.sounds.map((s) => s.data.length)).toEqual([307, 207, 257, 107])
    expect(got.sounds.map((s) => Math.round((s.pts - 5) * 48000))).toEqual([0, 1024, 2048, 3072])
    expect(got.sounds[0]).toMatchObject({ codec: 'mp4a.40.2', rate: 48000, channels: 2 })
  })

  it('knows European Dolby by its descriptor, and old MP2 as something it cannot play', () => {
    // 48 kHz, 192 kbit/s, two channels.
    const dolby = [0x0b, 0x77, 0, 0, 0x14, 0x40, 0x40, 0, ...Array(760).fill(1)]
    const europe = read([...tables([[0x1b, 0x101], [6, 0x102, [0x6a, 1, 0]]]), ...piece(0x102, 5, [...dolby, ...dolby], true)])
    expect(europe.sounds.map((s) => [s.codec, s.channels, s.data.length])).toEqual([['ac-3', 2, 768], ['ac-3', 2, 768]])
    const old = read([...tables([[0x1b, 0x101], [4, 0x102]]), ...piece(0x102, 5, [0xff, 0xfd, 0x84, 0, ...Array(572).fill(0)], true), ...piece(0x101, 5, IDR), ...piece(0x101, 6, IDR)])
    expect(old.sounds).toEqual([])
    expect(old.found).toEqual([{ video: 'avc1.640028', audio: 'unknown' }])
  })

  it('says when there are no pictures it can read', () => {
    expect(read(tables([[0x24, 0x101], [0x0f, 0x102]])).found).toEqual([{ video: null, audio: 'known' }])
  })

  it('finds its place again after lost data, and carries on when the counter starts over', () => {
    const wrap = 2 ** 33 / 90000
    const got = read([...tables([[0x1b, 0x101]]), ...piece(0x101, wrap - 1, IDR), 1, 2, 0x47, 4, 5, ...piece(0x101, wrap + 1, IDR), ...piece(0x101, wrap + 2, IDR)])
    expect(got.pictures.map((p) => +(p.pts - wrap).toFixed(2))).toEqual([-1, 1])
  })
})
