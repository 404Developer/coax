// Directional focus. Anything with [data-f] can hold focus; the topmost
// [data-scope] traps it. [data-nav="row"] keeps left/right inside one row.

export type Direction = 'up' | 'down' | 'left' | 'right'
export interface Box { left: number; top: number; right: number; bottom: number }

/** Distance along the direction, plus a penalty for being out of line; null when behind. */
export function score(from: Box, to: Box, direction: Direction): number | null {
  const horizontal = direction === 'left' || direction === 'right'
  const [a, b] = horizontal
    ? [{ lo: from.left, hi: from.right }, { lo: to.left, hi: to.right }]
    : [{ lo: from.top, hi: from.bottom }, { lo: to.top, hi: to.bottom }]
  const [c, d] = horizontal
    ? [{ lo: from.top, hi: from.bottom }, { lo: to.top, hi: to.bottom }]
    : [{ lo: from.left, hi: from.right }, { lo: to.left, hi: to.right }]
  const forward = direction === 'right' || direction === 'down'
  const middle = (r: { lo: number; hi: number }) => (r.lo + r.hi) / 2
  if (forward ? middle(b) <= middle(a) || b.hi <= a.hi : middle(b) >= middle(a) || b.lo >= a.lo) return null
  const gap = Math.max(0, forward ? b.lo - a.hi : a.lo - b.hi)
  const apart = Math.max(0, d.lo - c.hi, c.lo - d.hi)
  // Side by side but overlapping along the axis: not really in that direction.
  if (gap === 0 && apart > 0) return null
  return gap + apart * 2.5 + Math.abs(middle(c) - middle(d)) * 0.1
}

function scope(): HTMLElement {
  const scopes = document.querySelectorAll<HTMLElement>('[data-scope]')
  return scopes[scopes.length - 1] ?? document.body
}

function reachable(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-f]')).filter((el) => el.offsetParent !== null && !el.hasAttribute('disabled'))
}

export function focused(): HTMLElement | null {
  const el = document.activeElement as HTMLElement | null
  return el && el.matches('[data-f]') && scope().contains(el) ? el : null
}

export function focus(el: HTMLElement | null | undefined) {
  if (!el) return false
  el.focus({ preventScroll: true })
  reveal(el)
  return true
}

export function focusFirst(root: ParentNode = scope()) {
  const first = root.querySelector<HTMLElement>('[data-f][data-default]') ?? root.querySelector<HTMLElement>('[data-f]:not([disabled])')
  return focus(first)
}

/** Where the viewer last was on the page behind menus and the player. */
let place: { el: HTMLElement; list: HTMLElement | null; box: Box } | null = null

/** The last thing used on the page itself, rather than in the menu above it. */
let used: HTMLElement | null = null
export const lastUsed = () => (used?.isConnected ? used : null)

/** Focus for something already in its place: nothing scrolls. */
export const settle = (el: HTMLElement | null | undefined) => el?.focus({ preventScroll: true })

export function remember(el: HTMLElement) {
  if (el.matches('.view [data-f]')) used = el
  if (el.matches('.shell [data-f]')) place = { el, list: el.closest('[data-scroll]'), box: el.getBoundingClientRect() }
}

/** Goes back there. If that item is gone, the nearest one in the same list takes its place. */
export function resume(): boolean {
  if (focused()) return true
  if (place?.el.isConnected) return focus(place.el)
  if (!place?.list?.isConnected) return focusFirst()
  const { box } = place
  const far = (el: HTMLElement) => {
    const b = el.getBoundingClientRect()
    return Math.abs(b.left - box.left) + Math.abs(b.top - box.top)
  }
  const [nearest] = reachable(place.list).sort((a, b) => far(a) - far(b))
  return nearest ? focus(nearest) : focusFirst()
}

/** The closest of `pool` in a direction, or null when nothing lies there. */
export function nearest(from: HTMLElement, pool: HTMLElement[], direction: Direction): HTMLElement | null {
  const box = from.getBoundingClientRect()
  let best: HTMLElement | null = null
  let bestScore = Infinity
  for (const el of pool) {
    const s = el === from ? null : score(box, el.getBoundingClientRect(), direction)
    if (s !== null && s < bestScore) [best, bestScore] = [el, s]
  }
  return best
}

export function move(direction: Direction): boolean {
  const from = focused()
  const root = scope()
  if (!from) return focusFirst(root)
  const row = from.closest<HTMLElement>('[data-nav="row"]')
  const sideways = direction === 'left' || direction === 'right'
  let best = nearest(from, reachable(sideways && row ? row : root).filter((el) => sideways || !row || !row.contains(el)), direction)
  if (!best && sideways && row && !row.hasAttribute('data-closed')) {
    // Leaving a row sideways is allowed when something sits beside the whole row.
    const edge = row.getBoundingClientRect()
    let bestScore = Infinity
    for (const el of reachable(root).filter((el) => !row.contains(el))) {
      const s = score(edge, el.getBoundingClientRect(), direction)
      if (s !== null && s < bestScore) [best, bestScore] = [el, s]
    }
  }
  // Entering a set of choices lands on the current one, and entering a row of buttons on its main one.
  const entered = sideways ? null : best?.closest<HTMLElement>('[role="radiogroup"], .buttons[data-nav="row"]')
  const chosen = entered && !entered.contains(from) ? entered.querySelector<HTMLElement>('[role="radio"][data-f][aria-checked="true"], [data-f][data-default]:not([disabled])') : null
  return best ? focus(chosen ?? best) : false
}

/** Scrolls the focused element's own containers, never the page. */
export function reveal(el: HTMLElement) {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const x = node.dataset.scroll === 'x'
    const y = node.dataset.scroll === 'y'
    if (!x && !y) continue
    const [outer, inner] = [node.getBoundingClientRect(), (el.closest<HTMLElement>('[data-snap]') ?? el).getBoundingClientRect()]
    if (x) {
      const own = el.getBoundingClientRect()
      const margin = Math.min(outer.width * 0.22, own.width)
      if (own.left < outer.left + margin || own.right > outer.right - margin) {
        node.scrollTo({ left: node.scrollLeft + own.left - outer.left - margin, behavior: 'smooth' })
      }
    } else if (node.dataset.align === 'start') {
      node.scrollTo({ top: node.scrollTop + inner.top - outer.top - 8, behavior: 'smooth' })
    } else {
      const margin = Math.min(outer.height * 0.2, inner.height)
      if (inner.top < outer.top + margin) node.scrollTo({ top: node.scrollTop + inner.top - outer.top - margin, behavior: 'smooth' })
      else if (inner.bottom > outer.bottom - margin) node.scrollTo({ top: node.scrollTop + inner.bottom - outer.bottom + margin, behavior: 'smooth' })
    }
  }
}
