import { createMemo, createResource, createSignal, For, onCleanup, onMount } from 'solid-js'
import type { Category, Channel } from '../engine/types'
import { Grid } from '../components/grid'
import { count } from '../format'
import { focus, focusFirst } from '../nav/focus'
import { onAction } from '../nav/keys'
import { call, dropPreview, modality, revision, setViewArg, state, viewArg, wantPreview } from '../store'
import { steady } from '../steady'

const preview = (channel: Channel) => {
  // On a remote the preview plays inside the focused card.
  if (modality() === 'keys') wantPreview(channel, () => document.querySelector<HTMLElement>(`[data-id="${channel.id}"] .card__preview`) ?? undefined, 'over')
}

export const Channels = () => {
  let list!: HTMLDivElement
  const [categories] = createResource(revision, () => call<Category[]>('categories'), { storage: steady })
  const shown = createMemo(() => (categories.latest ?? []).filter((c) => !c.hidden))
  const [group, setGroup] = createSignal<string | null>(viewArg())
  const many = () => state.providers.filter((p) => p.enabled).length > 1
  const total = () => shown().reduce((n, c) => n + c.count, 0)
  onMount(() => { if (!viewArg()) focusFirst(list) })
  onCleanup(dropPreview)
  onCleanup(() => setViewArg(null))
  onCleanup(onAction((action) => {
    // Back returns to the category list before leaving the screen.
    if (action !== 'back' || list.contains(document.activeElement) || !document.activeElement?.closest('.grid')) return false
    return focus(list.querySelector<HTMLElement>('.is-active'))
  }, 5))
  return (
    <div class="split">
      <div class="side" data-scroll="y" ref={list}>
        <button type="button" class="side__item" classList={{ 'is-active': !group() }} data-f onClick={() => setGroup(null)}>All channels<i>{count(total())}</i></button>
        <For each={shown()}>
          {(c) => (
            <button type="button" class="side__item" classList={{ 'is-active': group() === c.id }} data-f onClick={() => setGroup(c.id)}>
              <span>{c.name}{many() && <small>{state.providers.find((p) => p.id === c.provider)?.name}</small>}</span><i>{count(c.count)}</i>
            </button>
          )}
        </For>
      </div>
      <Grid
        source={group() ?? ''} onFocus={preview}
        load={(offset, limit) => call('channels', { group: group() ?? undefined, offset, limit })}
        empty={<p>No channels here. Hidden categories can be shown again in Settings.</p>}
      />
    </div>
  )
}

export const Saved = () => {
  onCleanup(dropPreview)
  return (
    <div class="page">
      <h1 class="page__title">Saved channels</h1>
      <Grid
        source="saved" onFocus={preview}
        load={(offset, limit) => call('channels', { list: 'favourites', offset, limit })}
        empty={<><p>Nothing saved yet.</p><p class="quiet">Hold OK on a channel, or right-click it, and choose Save channel.</p></>}
      />
    </div>
  )
}
