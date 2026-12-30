// A small multiplexer, for streams that say exactly what a test wants.

function packets(pid: number, body: number[]) {
  const out: number[] = []
  for (let at = 0, first = true; at < body.length; first = false) {
    const part = body.slice(at, at + 184)
    at += part.length
    const spare = 184 - part.length
    out.push(0x47, (first ? 0x40 : 0) | (pid >> 8), pid & 255, spare ? 0x30 : 0x10)
    if (spare) out.push(spare - 1, ...(spare > 1 ? [0, ...Array(spare - 2).fill(255)] : []))
    out.push(...part)
  }
  return out
}

const table = (pid: number, id: number, body: number[]) => packets(pid, [0, id, 0xb0, body.length + 9, 0, 1, 0xc1, 0, 0, ...body, 0, 0, 0, 0])
export const tables = (tracks: [number, number, number[]?][]) => [
  ...table(0, 0, [0, 0, 0xe0, 0x10, 0, 1, 0xe1, 0]),
  ...table(0x100, 2, [0xe1, 1, 0xf0, 0, ...tracks.flatMap(([type, pid, more = []]) => [type, 0xe0 | (pid >> 8), pid & 255, 0xf0, more.length, ...more])]),
]

export function piece(pid: number, seconds: number, body: number[], sized = false) {
  const t = Math.round(seconds * 90000) % 2 ** 33
  const bits = (from: number, count: number) => Math.floor(t / 2 ** from) % 2 ** count
  const time = [0x21 | (bits(30, 3) << 1), bits(22, 8), (bits(15, 7) << 1) | 1, bits(7, 8), (bits(0, 7) << 1) | 1]
  const size = sized ? body.length + 8 : 0
  return packets(pid, [0, 0, 1, 0xe0, size >> 8, size & 255, 0x80, 0x80, 5, ...time, ...body])
}
