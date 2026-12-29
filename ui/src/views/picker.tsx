import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js'
import type { Category, Channel } from '../engine/types'
import { Button, Icon } from '../components/brand'
import { TextField } from '../components/form'
import { Grid } from '../components/grid'
import { count } from '../format'
import { focus, focusFirst, resume } from '../nav/focus'
import { onAction } from '../nav/keys'
import { call, openCategory, picking, player, revision, setPicking, state, theatre, togglePick, watchTogether } from '../store'
import { steady } from '../steady'

const MOVES = ['up', 'down', 'left', 'right', 'ok', 'chup', 'chdown']

/** Chooses the channels to watch side by side. */
export const Picker = () => {
  let root!: HTMLDivElement
  let list!: HTMLDivElement
  const [categories, { refetch }] = createResource(revision, () => call<Category[]>('categories'), { storage: steady })
  const shown = createMemo(() => (categories.latest ?? []).filter((c) => !c.hidden))
  const [group, setGroup] = createSignal<string | null>(null)
  const choose = async (entry: Category) => {
    const c = await openCategory(entry)
    if (!c) return
    if (entry.shut) await refetch()
    setText('')
    setQuery('')
    setGroup(c.id)
    if (entry.whole) focus(list.querySelector<HTMLElement>('.is-active'))
  }
  const [text, setText] = createSignal('')
  const [query, setQuery] = createSignal('')
  createEffect(on(text, (value) => {
    const timer = setTimeout(() => setQuery(value.trim()), 180)
    onCleanup(() => clearTimeout(timer))
  }))
  const chosen = () => picking() ?? []
  const close = () => setPicking(null)
  // Most accounts allow only a few streams, so say so before the first refusal.
  const limits = () => state.providers.filter((p) => p.enabled && p.maxConnections > 0 && p.maxConnections < player.capacity)
    .map((p) => `${p.name} allows ${p.maxConnections}`).join(', ')
  const load = async (offset: number, limit: number) => {
    if (!query()) return call<{ total: number; items: Channel[] }>('channels', { group: group() ?? undefined, offset, limit })
    const { channels } = await call<{ channels: Channel[] }>('search', { q: query(), limit: 60 })
    return { total: channels.length, items: channels }
  }
  onMount(() => focusFirst(list))
  onCleanup(() => { if (!theatre()) queueMicrotask(resume) })
  onCleanup(onAction((action) => {
    if (action === 'back') {
      if (!document.activeElement?.closest('.grid') || !focus(list.querySelector<HTMLElement>('.is-active'))) close()
      return true
    }
    // Everything else would act on what is behind.
    return !MOVES.includes(action)
  }, 50))
  return (
    <div class="picker" data-scope role="dialog" aria-label="Multiview" ref={root}>
      <div class="picker__head">
        <div class="picker__title">
          <h1>Multiview</h1>
          <p class="quiet">Choose up to {player.capacity} channels. You hear the one with the ring.{limits() && ` ${limits()} at once.`}</p>
        </div>
        <div class="buttons" data-nav="row">
          <Button label={chosen().length > 1 ? `Watch ${chosen().length} together` : 'Watch'} icon="multi" kind="primary" disabled={!chosen().length} onPress={() => watchTogether(chosen())} />
          <Show when={chosen().length}><Button label="Clear" onPress={() => { setPicking([]); focusFirst(list) }} /></Show>
          <Button label="Cancel" onPress={close} />
        </div>
      </div>
      <div class="picker__chosen" data-nav="row">
        <For each={chosen()} fallback={<p class="note">Nothing chosen yet.</p>}>
          {(c, i) => <button type="button" class="chip" data-f aria-label={`Remove ${c.title}`} onClick={() => { togglePick(c); if (document.activeElement === document.body) focusFirst(list) }}><b>{i() + 1}</b><span>{c.title}</span><Icon name="close" /></button>}
        </For>
      </div>
      <div class="split picker__body">
        <div class="side" data-scroll="y" ref={list}>
          <TextField label="Find a channel" placeholder="Find a channel" icon="search" value={text()} onInput={setText} />
          <button type="button" class="side__item" classList={{ 'is-active': !group() && !query() }} data-f data-default onClick={() => { setText(''); setQuery(''); setGroup(null) }}>All channels</button>
          <For each={shown()}>
            {(c) => (
              <button type="button" class="side__item" classList={{ 'is-active': !query() && group() === c.id }} data-f onClick={() => void choose(c)}>
                <span>{c.name}</span><i>{c.shut ? <Icon name="lock" /> : count(c.count)}</i>
              </button>
            )}
          </For>
        </div>
        <Grid
          source={query() ? `?${query()}` : group() ?? ''} load={load} empty={<p>No channels found.</p>}
          pick={{ place: (c) => chosen().findIndex((x) => x.id === c.id) + 1, toggle: togglePick }}
        />
      </div>
    </div>
  )
}
