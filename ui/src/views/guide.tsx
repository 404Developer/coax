import { batch, createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js'
import type { Category, Channel, GuideRow, Programme } from '../engine/types'
import { Art, Logo } from '../components/art'
import { Icon, Loop, Meter, Tags } from '../components/brand'
import { PreviewNote } from '../components/stage'
import { count, day, progress, span, time } from '../format'
import { focus, focusFirst, move } from '../nav/focus'
import { onAction, pressOrHold } from '../nav/keys'
import { call, clock, details, dropPreview, go, modality, openCategory, platform, preview, recall, revision, setDetails, setViewArg, shutAway, state, theatre, viewArg, wantPreview, watch } from '../store'
import { steady } from '../steady'

const HALF = 1800
const DAY = 86400
/** Rows and hours fetched together. */
const ROWS = 30
const BLOCK = 3 * 3600
const REACH = 6 * 3600
/** Rem per minute, from the brand's guide concept. */
const SCALE = 1.25
const ROW_REM = 7.4

interface Filter { group?: string; list?: 'favourites'; name: string }
/** What Back restores. */
interface Memory { start: number; row: number; top: number; cursor: number; filter: Filter; guided: boolean }

export const Guide = () => {
  let grid!: HTMLDivElement
  let host: HTMLDivElement | undefined
  const floor = () => Math.floor(clock() / HALF) * HALF
  const before: Memory | undefined = recall<Memory>('guide', () => ({ start: start(), row: row(), top: top(), cursor: cursor(), filter: filter(), guided: guided() }))
  // Time has passed since: what is over isn't shown again.
  const [start, setStart] = createSignal(Math.max(floor(), before?.start ?? 0))
  const [row, setRow] = createSignal(before?.row ?? 0)
  const [top, setTop] = createSignal(before?.top ?? 0)
  const [cursor, setCursor] = createSignal(Math.max(clock(), before?.cursor ?? 0))
  const [filter, setFilter] = createSignal<Filter>(before?.filter ?? { name: 'All channels' })
  const [guided, setGuided] = createSignal(before?.guided ?? state.providers.some((p) => p.stats.programmes > 0))
  const [total, setTotal] = createSignal<number | null>(null)
  const [chunks, setChunks] = createSignal<Record<string, GuideRow[]>>({})
  const [options, setOptions] = createSignal(false)
  const [size, setSize] = createSignal({ rows: 6, minutes: 120 })
  const [active, setActive] = createSignal(false)
  const [categories, { refetch }] = createResource(revision, () => call<Category[]>('categories'), { storage: steady })

  // A category that has been locked again makes way for the rest.
  createEffect(() => {
    const id = filter().group
    if (id && categories.latest && !categories.latest.some((c) => c.id === id && !c.shut)) setFilter({ name: 'All channels' })
  })

  const measure = () => {
    const unit = parseFloat(getComputedStyle(document.documentElement).fontSize)
    setSize({ rows: Math.max(1, Math.floor(grid.clientHeight / (ROW_REM * unit))), minutes: (grid.clientWidth / unit - 39) / SCALE })
  }
  onMount(() => {
    measure()
    window.addEventListener('resize', measure)
    if (!theatre()) focus(grid)
  })
  onCleanup(() => { window.removeEventListener('resize', measure); dropPreview() })

  const listing = createMemo(() => JSON.stringify([filter(), guided()]))
  const source = createMemo(() => `${listing()}#${revision()}`)
  const block = () => Math.floor(start() / BLOCK)
  const pending = new Set<string>()
  const chunkKey = (chunk: number, at = block()) => `${source()}/${at}/${chunk}`
  const load = async (chunk: number) => {
    const [key, from] = [chunkKey(chunk), block() * BLOCK]
    if (chunks()[key] || pending.has(key) || chunk < 0) return
    pending.add(key)
    const { name: _, ...only } = filter()
    const reply = await call<{ total: number; rows: GuideRow[] }>('guide', {
      ...only, guided: guided() && !only.list, offset: chunk * ROWS, limit: ROWS, from, to: from + BLOCK + REACH,
    })
    pending.delete(key)
    if (!key.startsWith(source())) return
    batch(() => {
      setTotal(reply.total)
      if (row() >= reply.total) showRow(Math.max(0, reply.total - 1))
      setTop((n) => Math.max(0, Math.min(n, reply.total - 1)))
      setChunks((old) => ({ ...old, [key]: reply.rows }))
    })
  }
  createEffect(on([source, listing], ([, now], last) => batch(() => {
    setChunks({})
    // The same channels with newer data keep the viewer's place, and so does coming back.
    if (!last || now === last[1]) return
    setTotal(null)
    setRow((n) => (n < ROWS ? n : 0))
    setTop((n) => (n < ROWS ? n : 0))
  })))
  createEffect(() => {
    source(); block()
    for (let c = Math.floor(top() / ROWS); c <= Math.floor((top() + size().rows + 6) / ROWS); c++) void load(c)
  })
  // Coming from a channel, the guide opens on it: in this list if it is there,
  // or else in one that has it.
  const find = async (id: string) => {
    const now = { from: clock(), to: clock() + HALF, limit: 0, find: id }
    const { name: _, ...only } = filter()
    const looks = [
      { apply: () => {}, params: { ...only, guided: guided() && !only.list } },
      { apply: () => setFilter({ name: 'All channels' }), params: { guided: guided() } },
      { apply: () => { setFilter({ name: 'All channels' }); setGuided(false) }, params: { guided: false } },
    ]
    for (const { apply, params } of looks) {
      const { at, total } = await call<{ at: number | null; total: number }>('guide', { ...now, ...params })
      if (at === null) continue
      batch(apply)
      batch(() => {
        setTotal(total)
        setStart(floor())
        setCursor(clock())
        setRow(at)
        setTop(Math.max(0, Math.min(at - 1, total - size().rows)))
      })
      return
    }
  }
  createEffect(on(viewArg, (id) => {
    if (!id) return
    setViewArg(null)
    void find(id)
  }))
  // Keep the timeline at the present unless the viewer moved ahead.
  createEffect(on(clock, () => {
    if (start() < floor()) setStart(floor())
    if (cursor() < clock() && !programmeAt(row(), cursor())) setCursor(clock())
  }, { defer: true }))

  const rowAt = (index: number) => chunks()[chunkKey(Math.floor(index / ROWS))]?.[index % ROWS]
  const programmeAt = (index: number, at: number) => rowAt(index)?.programmes.find((p) => p.start <= at && p.stop > at)
  const channel = () => rowAt(row())
  const chosen = createMemo<Programme | undefined>(() => {
    const list = rowAt(row())?.programmes ?? []
    return programmeAt(row(), cursor()) ?? list.find((p) => p.start > cursor() && p.start < cursor() + HALF)
  })
  const end = () => start() + size().minutes * 60
  const isLive = (p?: Programme) => !p || (p.start <= clock() && p.stop > clock())

  createEffect(() => {
    const [c, on] = [channel(), active() || modality() === 'pointer']
    if (c && on && !theatre() && !details() && !options()) wantPreview(c, () => host, 'over')
    else if (options() || details()) dropPreview()
  })

  const showRow = (next: number) => batch(() => {
    setRow(next)
    if (next < top()) setTop(next)
    // Keep one more row in sight below the selection.
    if (next > top() + size().rows - 2) setTop(Math.max(0, Math.min(next - size().rows + 2, (total() ?? 1) - size().rows)))
  })
  const point = (index: number, at: number) => {
    if (modality() === 'pointer') batch(() => { setRow(index); setCursor(at) })
  }
  const showTime = (at: number) => batch(() => {
    setCursor(at)
    const from = Math.floor(at / HALF) * HALF
    if (at < start()) setStart(Math.max(floor(), from))
    else if (at >= end() - 20 * 60) setStart(from - (size().minutes > 90 ? HALF : 0))
  })
  const shiftDay = (step: number) => {
    const next = Math.max(floor(), Math.min(start() + step * DAY, floor() + 3 * DAY))
    batch(() => { setStart(next); setCursor(next === floor() ? clock() : next) })
  }
  const lineup = () => Object.values(chunks()).flat() as Channel[]
  const activate = () => {
    const c = channel()
    if (!c) return
    const p = chosen()
    if (isLive(p)) watch({ ...c, now: p }, lineup())
    else setDetails({ channel: c, programme: p })
  }
  const more = () => channel() && setDetails({ channel: channel()!, programme: chosen() })

  const ok = pressOrHold(activate, more)
  onCleanup(onAction((action, repeat, at) => {
    if (action === 'red') { setOptions(true); return true }
    if (action === 'green') { go('search'); return true }
    if (action === 'yellow') { shiftDay(-1); return true }
    if (action === 'blue') { shiftDay(1); return true }
    if (document.activeElement !== grid) return false
    const rows = total() ?? 0
    switch (action) {
      case 'up': if (row() === 0) return move('up'); showRow(row() - 1); return true
      case 'down': if (row() < rows - 1) showRow(row() + 1); return true
      case 'chup': showRow(Math.max(0, row() - size().rows)); return true
      case 'chdown': showRow(Math.max(0, Math.min(rows - 1, row() + size().rows))); return true
      case 'right': {
        const next = chosen() ? chosen()!.stop : cursor() + HALF
        if (next < floor() + 3 * DAY) showTime(next)
        return true
      }
      case 'left': {
        const at = chosen()?.start ?? cursor()
        if (at <= clock()) setOptions(true)
        else showTime(Math.max(clock(), at - 1))
        return true
      }
      case 'ok':
        ok.down(at, repeat)
        return true
      case 'info': more(); return true
      default: return false
    }
  }, 5))
  let wheel = 0
  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const next = start() + Math.sign(e.deltaX || e.deltaY) * HALF
      if (next >= floor() && next < floor() + 3 * DAY) setStart(next)
      return
    }
    wheel += e.deltaY
    const step = Math.trunc(wheel / 50)
    if (!step) return
    wheel = 0
    setTop(Math.max(0, Math.min(top() + step, (total() ?? 1) - size().rows)))
  }

  const visible = createMemo(() => Array.from({ length: Math.min(size().rows + 1, Math.max(0, (total() ?? 0) - top())) }, (_, i) => top() + i))
  const x = (at: number) => ((at - start()) / 60) * SCALE
  const slots = createMemo(() => Array.from({ length: Math.ceil(size().minutes / 30) + 1 }, (_, i) => start() + i * HALF))
  const cells = (index: number) => (rowAt(index)?.programmes ?? []).filter((p) => p.stop > start() && p.start < end() + HALF)

  return (
    <div class="guide">
      <div class="guide__stage">
        <Show when={channel()} keyed>{(c) => <Art channel={c} programme={chosen() ?? c.now} />}</Show>
        <div class="card__preview" classList={{ 'is-live': preview.playing && preview.channel === channel()?.id }} ref={host} />
        <Show when={isLive(chosen()) && channel()}><span class="live guide__live">Live</span></Show>
      </div>
      <div class="guide__details">
        <Show when={channel()}>
          {(c) => (
            <>
              <h1>{chosen()?.title ?? c().title}</h1>
              <p class="meta">{[chosen() && span(chosen()!), c().title, chosen()?.episode, chosen()?.category].filter(Boolean).join(' · ')}</p>
              <p class="guide__desc">{chosen()?.desc ?? (chosen() ? chosen()!.subtitle ?? '' : 'No guide data for this channel. You can still watch it.')}</p>
              <Show when={chosen() && isLive(chosen())}><Meter value={progress(chosen()!, clock())} /></Show>
              <div class="tags"><Tags items={[c().quality, c().region, chosen()?.isNew && 'New']} /><PreviewNote channel={c()} /></div>
            </>
          )}
        </Show>
      </div>
      <div class="guide__times">
        <button type="button" class="guide__filter" onClick={() => setOptions(true)}>{filter().name}</button>
        <div class="guide__ruler">
          <For each={slots()}>{(at) => <span style={{ left: `${x(at)}rem`, opacity: x(clock()) - x(at) > -2.2 && x(clock()) - x(at) < 9.5 ? 0 : 1 }}>{time(at)}</span>}</For>
          <Show when={clock() >= start() && clock() < end()}><i class="guide__now" style={{ left: `${x(clock())}rem` }} /></Show>
          <Show when={start() - floor() >= DAY - HALF * 2 || day(start(), clock()) !== 'Today'}><b class="guide__day">{day(start(), clock())}</b></Show>
        </div>
      </div>
      <div
        class="guide__grid" classList={{ 'is-active': active() || modality() === 'pointer' }} data-f data-default tabindex="-1" ref={grid} role="grid" aria-label="TV guide"
        onFocus={() => setActive(true)} onBlur={() => { setActive(false); ok.cancel() }} onKeyUp={(e) => { if (e.key === 'Enter') ok.up(e.timeStamp) }} onWheel={onWheel}
      >
        <Show when={total() !== null} fallback={<div class="centre"><Loop /></div>}>
          <Show when={total()} fallback={<div class="centre centre--text"><p>{shutAway() && !filter().group ? 'Nothing to show without the PIN. Open Categories to type it.' : filter().list ? 'Save some channels and they appear here.' : 'No channels with guide data in this category.'}</p></div>}>
            <For each={visible()}>
              {(index) => (
                <div class="guide__row" classList={{ 'is-current': index === row() }}>
                  <Show when={rowAt(index)} fallback={<div class="guide__channel" />}>
                    {(r) => (
                      <button type="button" class="guide__channel" tabindex="-1" onClick={() => watch(r(), lineup())} onPointerEnter={() => point(index, clock())} onPointerMove={() => point(index, clock())}>
                        <span class="guide__number">{r().number}</span><span class="guide__name">{r().title}</span><Logo channel={r()} />
                      </button>
                    )}
                  </Show>
                  <div class="guide__track">
                    <For each={cells(index)} fallback={<Show when={rowAt(index)}><div class="guide__cell guide__cell--none" classList={{ 'is-chosen': index === row() }} onClick={() => { setRow(index); activate() }}>No guide data</div></Show>}>
                      {(p) => (
                        <button
                          type="button" tabindex="-1" class="guide__cell" classList={{ 'is-chosen': index === row() && chosen()?.start === p.start, 'is-past': p.stop <= clock() }}
                          style={{ left: `${Math.max(0, x(p.start))}rem`, width: `${x(Math.min(p.stop, end() + HALF)) - Math.max(0, x(p.start)) - 0.9}rem` }}
                          onPointerEnter={() => point(index, Math.max(p.start, start()))} onPointerMove={() => point(index, Math.max(p.start, start()))}
                          onClick={() => { batch(() => { setRow(index); setCursor(Math.max(p.start, Math.min(clock(), p.stop - 1))) }); activate() }}
                          onContextMenu={(e) => { e.preventDefault(); setDetails({ channel: rowAt(index)!, programme: p }) }}
                        >
                          <Show when={!(index === row() && chosen()?.start === p.start)}><span class="guide__at">{time(p.start)}</span></Show>{p.title}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              )}
            </For>
            <Show when={clock() >= start() && clock() < end()}><i class="guide__line" style={{ left: `${39 + x(clock())}rem` }} /></Show>
          </Show>
        </Show>
      </div>
      <div class="guide__hints" classList={{ 'guide__hints--keys': platform.tv }}>
        <button type="button" onClick={() => setOptions(true)}><i class="dot dot--cream dot--red" />Categories</button>
        <button type="button" onClick={() => go('search')}><i class="dot dot--green" />Search</button>
        <button type="button" onClick={() => shiftDay(-1)}><i class="dot dot--yellow" />Day −</button>
        <button type="button" onClick={() => shiftDay(1)}><i class="dot dot--blue" />Day +</button>
      </div>
      <Show when={options()}>
        <Options
          categories={(categories.latest ?? []).filter((c) => !c.hidden)} current={filter().group ?? filter().list ?? ''} guided={guided()} onGuided={setGuided}
          onLocked={async (entry) => {
            const c = await openCategory(entry)
            if (!c) return
            await refetch()
            batch(() => { setFilter({ group: c.id, name: c.name }); setRow(0); setTop(0); setOptions(false) })
            focus(grid)
          }}
          onPick={(next) => { batch(() => { setFilter(next); setRow(0); setTop(0); setOptions(false) }); focus(grid) }}
          onClose={() => { setOptions(false); focus(grid) }}
        />
      </Show>
    </div>
  )
}

const Options = (props: {
  categories: Category[]
  current: string
  guided: boolean
  onGuided: (value: boolean) => void
  onPick: (filter: Filter) => void
  onLocked: (category: Category) => void
  onClose: () => void
}) => {
  let root!: HTMLDivElement
  onMount(() => (focus(root.querySelector<HTMLElement>('.is-active')) ? null : focusFirst(root)))
  onCleanup(onAction((action) => {
    if (action !== 'back' && action !== 'right') return false
    props.onClose()
    return true
  }, 50))
  return (
    <div class="veil veil--left" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="drawer" data-scope data-scroll="y" ref={root} role="dialog" aria-label="Guide categories">
        <button type="button" class="side__item" role="switch" aria-checked={props.guided} data-f onClick={() => props.onGuided(!props.guided)}>Only channels with guide data<i>{props.guided && <Icon name="check" />}</i></button>
        <button type="button" class="side__item" classList={{ 'is-active': !props.current }} data-f onClick={() => props.onPick({ name: 'All channels' })}>All channels</button>
        <button type="button" class="side__item" classList={{ 'is-active': props.current === 'favourites' }} data-f onClick={() => props.onPick({ list: 'favourites', name: 'Saved channels' })}>Saved channels</button>
        <For each={props.categories}>
          {(c) => <button type="button" class="side__item" classList={{ 'is-active': props.current === c.id }} data-f onClick={() => (c.shut ? props.onLocked(c) : props.onPick({ group: c.id, name: c.name }))}><span>{c.name}</span><i>{c.shut ? <Icon name="lock" /> : count(c.count)}</i></button>}
        </For>
      </div>
    </div>
  )
}
