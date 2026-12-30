import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js'
import type { Category, Channel } from '../engine/types'
import { Icon } from '../components/brand'
import { Grid, type Spot } from '../components/grid'
import { WhyEmpty } from '../components/empty'
import { Locked } from '../components/pin'
import { count } from '../format'
import { focus, focusFirst, settle } from '../nav/focus'
import { onAction } from '../nav/keys'
import { allOff, call, dropPreview, modality, openCategory, recall, revision, shutAway, state, viewArg, wantPreview } from '../store'
import { steady } from '../steady'

const preview = (channel: Channel) => {
  // On a remote the preview plays inside the focused card.
  if (modality() === 'keys') wantPreview(channel, () => document.querySelector<HTMLElement>(`[data-id="${channel.id}"] .card__preview`) ?? undefined, 'over')
}

/** What Back restores. */
interface Memory { group: string | null; grid: Spot; side: number }

export const Channels = () => {
  let list!: HTMLDivElement
  let where!: () => Spot
  const before: Memory | undefined = recall<Memory>('channels', () => ({ group: group(), grid: where(), side: list.scrollTop }))
  const [categories, { refetch }] = createResource(revision, () => call<Category[]>('categories'), { storage: steady })
  const shown = createMemo(() => (categories.latest ?? []).filter((c) => !c.hidden))
  const [group, setGroup] = createSignal<string | null>(before ? before.group : viewArg())
  // One that has been locked again makes way for the rest.
  createEffect(() => { if (group() && categories.latest && !categories.latest.some((c) => c.id === group() && !c.shut)) setGroup(null) })
  const choose = async (entry: Category) => {
    const c = await openCategory(entry)
    if (!c) return
    if (entry.shut) await refetch()
    setGroup(c.id)
    if (entry.whole) focus(list.querySelector<HTMLElement>('.is-active'))
  }
  const many = () => state.providers.filter((p) => p.enabled).length > 1
  const total = () => shown().reduce((n, c) => n + c.count, 0)
  onMount(() => { if (!before && !viewArg()) focusFirst(list) })
  let back = before
  createEffect(on(categories, (ready) => {
    if (!ready || !back) return
    list.scrollTop = back.side
    if (back.grid.index === null) settle(list.querySelector<HTMLElement>('.is-active'))
    back = undefined
  }))
  onCleanup(dropPreview)
  onCleanup(onAction((action) => {
    // With keys, Back returns to the category list before leaving the screen.
    if (action !== 'back' || modality() !== 'keys' || list.contains(document.activeElement) || !document.activeElement?.closest('.grid')) return false
    return focus(list.querySelector<HTMLElement>('.is-active'))
  }, 5))
  return (
    <div class="split">
      <div class="side" data-scroll="y" ref={list}>
        <button type="button" class="side__item" classList={{ 'is-active': !group() }} data-f onClick={() => setGroup(null)}>All channels<i>{count(total())}</i></button>
        <For each={shown()}>
          {(c) => (
            <button type="button" class="side__item" classList={{ 'is-active': group() === c.id }} data-f onClick={() => void choose(c)}>
              <span>{c.name}{many() && !c.whole && <small>{state.providers.find((p) => p.id === c.provider)?.name}</small>}</span><i>{c.shut ? <Icon name="lock" /> : count(c.count)}</i>
            </button>
          )}
        </For>
      </div>
      <Grid
        source={group() ?? ''} onFocus={preview} spot={before?.grid} where={(read) => (where = read)}
        load={(offset, limit) => call('channels', { group: group() ?? undefined, offset, limit })}
        empty={<Show when={allOff() || shutAway()} fallback={<p>No channels here. Hidden categories can be shown again in Settings.</p>}><WhyEmpty /></Show>}
      />
    </div>
  )
}

export const Saved = () => {
  let where!: () => Spot
  const before = recall('saved', () => ({ grid: where() }))
  onCleanup(dropPreview)
  return (
    <div class="page">
      <h1 class="page__title">Saved channels</h1>
      <Grid
        source="saved" onFocus={preview} spot={before?.grid} where={(read) => (where = read)}
        load={(offset, limit) => call('channels', { list: 'favourites', offset, limit })}
        empty={<Show when={shutAway() && state.favourites.length} fallback={<><p>Nothing saved yet.</p><p class="quiet">Hold OK on a channel, or right-click it, and choose Save channel.</p></>}><Locked /></Show>}
      />
    </div>
  )
}
