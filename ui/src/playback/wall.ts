export interface Part { left: number; top: number; width: number; height: number }

const PICTURE = 16 / 9

/**
 * Shares a screen between channels, as fractions of it: every picture as large
 * as it can be, side by side before stacked, with a short last row centred.
 */
export function split(count: number, ratio = PICTURE): Part[] {
  if (count < 2) return Array.from({ length: count }, () => ({ left: 0, top: 0, width: 1, height: 1 }))
  let best = { columns: 1, rows: count, width: 0 }
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns)
    const width = Math.min(1 / columns, PICTURE / (rows * ratio))
    if (width > best.width - 1e-6) best = { columns, rows, width: Math.max(width, best.width) }
  }
  const { columns, rows, width } = best
  const height = (width * ratio) / PICTURE
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / columns)
    const inRow = Math.min(columns, count - row * columns)
    return { left: (1 - inRow * width) / 2 + (i % columns) * width, top: (1 - rows * height) / 2 + row * height, width, height }
  })
}
