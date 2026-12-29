import { createEffect, createResource, createSignal, For, on, onCleanup, Show } from 'solid-js'
import type { Channel, Programme } from '../engine/types'
import { Card } from '../components/card'
import { Art } from '../components/art'
import { TextField } from '../components/form'
import { day, span } from '../format'
import { lastUsed, settle } from '../nav/focus'
import { call, clock, dropPreview, recall, setDetails, state, watch } from '../store'

interface Results { channels: Channel[]; programmes: { channel: Channel; programme: Programme }[] }

/** What Back restores. */
interface Memory { text: string; top: number; hit: number }

export const Search = () => {
  let list!: HTMLDivElement
  const hits = () => Array.from(list.querySelectorAll<HTMLElement>('[data-f]'))
  const before: Memory | undefined = recall<Memory>('search', () => ({ text: text(), top: list.scrollTop, hit: hits().indexOf(lastUsed()!) }))
  const [text, setText] = createSignal(before?.text ?? '')
  const [query, setQuery] = createSignal(text().trim())
  createEffect(on(text, (value) => {
    const timer = setTimeout(() => setQuery(value.trim()), 180)
    onCleanup(() => clearTimeout(timer))
  }))
  const [results] = createResource(() => (query() ? ([query(), state.lock.open] as const) : null), ([q]) => call<Results>('search', { q, limit: 40 }))
  let back = before
  createEffect(on(results, (found) => {
    if (!found || !back) return
    list.scrollTop = back.top
    settle(hits()[back.hit])
    back = undefined
  }))
  onCleanup(dropPreview)
  const none = () => query() && results() && !results()!.channels.length && !results()!.programmes.length
  const live = (p: Programme) => p.start <= clock()
  return (
    <div class="page search">
      <TextField label="Search" icon="search" placeholder="Channels, programmes, teams, films" value={text()} onInput={setText} autofocus={!before || before.hit < 0} big />
      <div class="search__results" data-scroll="y" ref={list}>
        <Show when={none()}><p class="centre centre--text">Nothing matches “{query()}”. Search covers every visible channel and the next 24 hours of the guide.</p></Show>
        <Show when={query() ? results.latest : undefined}>
          {(found) => (
            <>
              <Show when={found().programmes.length}>
                <h2 class="row__title">On now and coming up</h2>
                <div class="hits">
                  <For each={found().programmes}>
                    {({ channel, programme }) => (
                      <button type="button" class="hit" data-f onClick={() => (live(programme) ? watch(channel) : setDetails({ channel, programme }))}>
                        <Art channel={channel} programme={programme} />
                        <span class="hit__text">
                          <span class="card__channel">{channel.title}</span>
                          <span class="card__title">{programme.title}</span>
                          <span class="card__left">{live(programme) ? <b class="live">Live</b> : `${day(programme.start, clock())} `}{span(programme)}</span>
                        </span>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={found().channels.length}>
                <h2 class="row__title">Channels</h2>
                <div class="search__channels"><For each={found().channels}>{(c) => <Card channel={c} list={() => found().channels} />}</For></div>
              </Show>
            </>
          )}
        </Show>
      </div>
    </div>
  )
}
