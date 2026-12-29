import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js'
import type { Channel } from '../engine/types'
import { focus } from '../nav/focus'
import { onAction } from '../nav/keys'
import { modality, revision } from '../store'
import { Card, type Picking } from './card'
import { Loop } from './brand'

const PAGE = 60

/**
 * A grid over any number of channels. Only visible rows exist in the page, and
 * channels load a page at a time, so 40,000 behave like 40.
 */
export const Grid = (props: {
  /** What is listed. A new one starts at the top; new data for the same one doesn't. */
  source: string
  load: (offset: number, limit: number) => Promise<{ total: number; items: Channel[] }>
  empty: JSX.Element
  onFocus?: (channel: Channel) => void
  pick?: Picking
}) => {
  let root!: HTMLDivElement
  const [total, setTotal] = createSignal<number | null>(null)
  const [pages, setPages] = createSignal<Record<number, Channel[]>>({})
  const [size, setSize] = createSignal({ width: 1, height: 1, unit: 10 })
  const [top, setTop] = createSignal(0)
  let wanted = new Set<number>()
  let turn = 0

  const measure = () => setSize({ width: root.clientWidth, height: root.clientHeight, unit: parseFloat(getComputedStyle(document.documentElement).fontSize) })
  onMount(() => {
    measure()
    window.addEventListener('resize', measure)
    onCleanup(() => window.removeEventListener('resize', measure))
  })

  const columns = createMemo(() => Math.max(1, Math.floor((size().width + 2.4 * size().unit) / (34.4 * size().unit))))
  const rowHeight = () => 31 * size().unit
  const rowCount = () => Math.ceil((total() ?? 0) / columns())
  const visible = createMemo(() => {
    const first = Math.max(0, Math.floor(top() / rowHeight()) - 1)
    const last = Math.min(rowCount(), Math.ceil((top() + size().height) / rowHeight()) + 2)
    return Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i)
  }, [], { equals: (a, b) => a.length === b.length && a[0] === b[0] })

  const fetchPage = async (page: number) => {
    if (wanted.has(page)) return
    wanted.add(page)
    const mine = turn
    const { total, items } = await props.load(page * PAGE, PAGE)
    if (mine !== turn) return
    batch(() => {
      setTotal(total)
      setPages((old) => ({ ...old, [page]: items }))
    })
  }
  const pagesInView = () => {
    const [rows, cols] = [visible(), columns()]
    if (!rows.length) return [0]
    const [first, last] = [Math.floor((rows[0] * cols) / PAGE), Math.floor(((rows[rows.length - 1] + 1) * cols - 1) / PAGE)]
    return Array.from({ length: last - first + 1 }, (_, i) => first + i)
  }
  createEffect(on([() => props.source, revision], ([source], before) => {
    turn++
    wanted = new Set()
    if (source === before?.[0]) {
      // Same list, newer data: what is on screen stays until its replacement arrives.
      const near = pagesInView()
      setPages((old) => Object.fromEntries(Object.entries(old).filter(([page]) => near.includes(Number(page)))))
      return near.forEach((page) => void fetchPage(page))
    }
    batch(() => {
      setPages({})
      setTotal(null)
      setTop(0)
    })
    if (root) root.scrollTop = 0
    void fetchPage(0)
  }))
  createEffect(() => {
    for (const page of pagesInView()) if (page * PAGE < (total() ?? 1)) void fetchPage(page)
  })
  const at = (index: number) => pages()[Math.floor(index / PAGE)]?.[index % PAGE]
  const loaded = () => Object.keys(pages()).map(Number).sort((a, b) => a - b).flatMap((p) => pages()[p])

  // Focus moves by index, because the next row may not exist in the page yet.
  onCleanup(onAction((action) => {
    const here = document.activeElement?.closest<HTMLElement>('[data-index]')
    if (!here || !root.contains(here)) return false
    const index = Number(here.dataset.index)
    const step = { left: -1, right: 1, up: -columns(), down: columns(), chup: -columns() * 3, chdown: columns() * 3 }[action as string]
    if (!step) return false
    if (action === 'left' && index % columns() === 0) return false
    if (action === 'right' && index % columns() === columns() - 1) return true
    let next = index + step
    if (action === 'chup') next = Math.max(index % columns(), next)
    if (next < 0) return false
    if (next >= total()!) {
      if (Math.floor(index / columns()) >= rowCount() - 1) return true
      next = total()! - 1
    }
    const y = Math.floor(next / columns()) * rowHeight()
    const target = Math.max(0, Math.min(y, Math.max(y + rowHeight() * 1.3 - size().height, root.scrollTop)))
    root.scrollTop = target
    setTop(target)
    const seek = (tries: number) => {
      const el = root.querySelector<HTMLElement>(`[data-index="${next}"] [data-f]`)
      if (el) focus(el)
      else if (tries) requestAnimationFrame(() => seek(tries - 1))
    }
    seek(60)
    return true
  }, 5))

  return (
    <div class="grid" ref={root} onScroll={() => setTop(root.scrollTop)} classList={{ 'grid--pointer': modality() === 'pointer' }}>
      <Show when={total() !== null} fallback={<div class="centre"><Loop /></div>}>
        <Show when={total()} fallback={<div class="centre centre--text">{props.empty}</div>}>
          <div class="grid__body" style={{ height: `${rowCount() * rowHeight()}px` }}>
            <For each={visible()}>
              {(row) => (
                <div class="grid__row" style={{ transform: `translateY(${row * rowHeight()}px)`, 'grid-template-columns': `repeat(${columns()}, minmax(0, 1fr))` }}>
                  <For each={Array.from({ length: Math.min(columns(), total()! - row * columns()) }, (_, i) => row * columns() + i)}>
                    {(index) => (
                      <div data-index={index} class="grid__cell">
                        <Show when={at(index)} fallback={<div class="card card--blank" data-f tabindex="-1"><div class="card__art" /></div>}>
                          {(channel) => <Card channel={channel()} list={loaded} default={index === 0} onFocus={props.onFocus} pick={props.pick} />}
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  )
}
