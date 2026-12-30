import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js'
import type { Channel, HomeRow } from '../engine/types'
import { Art } from '../components/art'
import { Button, Loop, Meter, Tags } from '../components/brand'
import { Row } from '../components/card'
import { WhyEmpty } from '../components/empty'
import { PreviewNote } from '../components/stage'
import { headline, left, progress, span, time } from '../format'
import { focused, focusFirst, lastUsed, settle } from '../nav/focus'
import { call, clock, dropPreview, go, modality, preview, recall, revision, setDetails, state, theatre, toggleFavourite, wantPreview, watch } from '../store'
import { steady } from '../steady'

const region = () => (navigator.language.split('-')[1] ?? '').toUpperCase()

/** What Back restores. Rows go by their id: watching something can add one or move them. */
interface Memory {
  picked: Channel | null
  turn: number
  /** The row at the top, and how far it was scrolled. */
  top: { row: string; at: number; by: number }
  rails: Record<string, number>
  used: { row: string; id?: string } | null
}

export const Home = () => {
  let rows!: HTMLDivElement
  let host: HTMLDivElement | undefined
  let title: HTMLHeadingElement | undefined
  const [home] = createResource(revision, () => call<{ hero: Channel[]; rows: HomeRow[] }>('home', { region: region() }), { storage: steady })
  const unit = () => parseFloat(getComputedStyle(document.documentElement).fontSize)
  const rails = () => Array.from(rows.querySelectorAll<HTMLElement>('.row__rail'))
  const before: Memory | undefined = recall<Memory>('home', () => {
    const [card, ids, height] = [lastUsed(), (home.latest?.rows ?? []).map((r) => r.id), 37 * unit()]
    const [at, row] = [Math.floor(rows.scrollTop / height), rails().findIndex((r) => r.contains(card))]
    return {
      picked: picked(), turn: turn(), top: { row: ids[at], at, by: rows.scrollTop / height - at },
      rails: Object.fromEntries(rails().map((r, i) => [ids[i], r.scrollLeft])),
      used: row < 0 ? null : { row: ids[row], id: card!.dataset.id },
    }
  })
  const [picked, setPicked] = createSignal<Channel | null>(before?.picked ?? null)
  createEffect(on(() => state.lock.open, () => setPicked(null), { defer: true }))
  const [turn, setTurn] = createSignal(before?.turn ?? 0)
  const [top, setTop] = createSignal(before ? (before.top.at + before.top.by) * 37 * unit() : 0)
  const [scrolled, setScrolled] = createSignal(false)

  // With a remote the stage follows focus; with a mouse it rotates highlights
  // and the preview plays inside the hovered card.
  const subject = createMemo<Channel | null>(() => {
    const hero = home.latest?.hero ?? []
    if (modality() === 'keys' && picked()) return picked()
    return hero[turn() % Math.max(1, hero.length)] ?? null
  })
  const rotate = setInterval(() => { if (!theatre() && modality() === 'pointer') setTurn((n) => n + 1) }, 12_000)
  onCleanup(() => { clearInterval(rotate); dropPreview() })

  const pick = (channel: Channel) => {
    setPicked(channel)
    if (modality() === 'keys') wantPreview(channel, () => host, 'under')
  }
  const track = () => {
    setTop(rows.scrollTop)
    setScrolled(modality() === 'pointer' && rows.scrollTop > 40)
  }
  let back = before
  const arrive = ({ top, rails: lefts, used }: Memory, now: HomeRow[]) => {
    const ids = now.map((r) => r.id)
    const at = ids.indexOf(top.row)
    rows.scrollTop = ((at < 0 ? top.at : at) + top.by) * 37 * unit()
    // Brings in the cards of the rows now in view.
    setTop(rows.scrollTop)
    rails().forEach((r, i) => { r.scrollLeft = lefts[ids[i]] ?? 0 })
    if (used) settle(rails()[ids.indexOf(used.row)]?.querySelector<HTMLElement>(used.id ? `[data-id="${used.id}"]` : '.card--all'))
  }
  onMount(() => createEffect(on(home, (ready) => {
    if (ready && back) { const memory = back; back = undefined; arrive(memory, ready.rows) }
    if (ready && !focused() && !theatre()) focusFirst(rows)
  })))
  const near = (i: number) => Math.abs(i - top() / (37 * unit())) < 3.5
  // A title that needs two lines gets smaller ones, to leave the header its space.
  createEffect(on(() => subject() && headline(subject()!), () => {
    if (!title) return
    title.classList.remove('is-long')
    title.classList.toggle('is-long', title.offsetHeight > 10 * unit())
  }))
  const showing = () => preview.playing && modality() === 'keys' && preview.channel === subject()?.id

  return (
    <div class="home" classList={{ 'is-scrolled': scrolled() }}>
      <div class="stage">
        <div class="stage__art" classList={{ 'is-live': showing() }}>
          <Show when={subject()} keyed>{(c) => <Art channel={c} programme={c.now} />}</Show>
          <div class="stage__video" ref={host} />
          <div class="stage__shade" />
        </div>
        <Show when={subject()}>
          {(c) => (
            <div class="stage__text">
              <p class="stage__channel"><span>{c().number}</span>{c().title}</p>
              <h1 ref={title}>{headline(c())}</h1>
              <Show when={c().now} fallback={<p class="meta">{c().next ? `Next: ${c().next!.title}, ${time(c().next!.start)}` : c().group}</p>}>
                {(p) => (
                  <>
                    <p class="meta">{[span(p()), p().episode, p().category].filter(Boolean).join(' · ')}</p>
                    <p class="stage__desc">{p().desc ?? p().subtitle ?? ''}</p>
                    <div class="stage__progress"><Meter value={progress(p(), clock())} knob /><span>{left(p(), clock())}</span></div>
                    <p class="stage__next"><Show when={c().next}>{(n) => <><b>Next</b> {n().title}, {time(n().start)}</>}</Show></p>
                  </>
                )}
              </Show>
              <Show when={modality() === 'pointer'} fallback={<div class="tags"><Tags items={[c().quality, c().region]} /><PreviewNote channel={c()} /></div>}>
                <div class="buttons">
                  <Button label="Watch live" icon="play" kind="primary" onPress={() => watch(c(), home()?.hero)} />
                  <Button label="Details" onPress={() => setDetails({ channel: c() })} />
                  <Button label={c().favourite ? 'Saved' : 'Save channel'} icon="heart" kind="round" active={c().favourite} onPress={() => void toggleFavourite(c())} />
                </div>
              </Show>
            </div>
          )}
        </Show>
      </div>
      <div class="rows" data-scroll="y" data-align="start" ref={rows} onScroll={track}>
        <Show when={home.latest} fallback={<div class="centre"><Loop /></div>}>
          <For each={home.latest!.rows} fallback={<div class="centre centre--text"><WhyEmpty /></div>}>
            {(row, i) => <Row row={row} near={near(i())} onFocus={pick} default={i() === 0} onAll={row.group ? () => go('channels', row.group) : undefined} />}
          </For>
        </Show>
      </div>
    </div>
  )
}
