import { createSignal, For, onCleanup, Show } from 'solid-js'
import type { Channel, HomeRow } from '../engine/types'
import { headline, left, progress } from '../format'
import { clock, dropPreview, modality, preview, setDetails, wantPreview, watch } from '../store'
import { Art } from './art'
import { Icon, Meter } from './brand'

/** Holding OK (or right-click) opens details instead of playing. */
export function pressable(play: () => void, more: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let held = false
  onCleanup(() => clearTimeout(timer))
  return {
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      if (e.repeat || timer) return
      held = false
      timer = setTimeout(() => { held = true; more() }, 600)
    },
    onKeyUp: (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !timer) return
      clearTimeout(timer)
      timer = undefined
      if (!held) play()
    },
    onClick: (e: MouseEvent) => { if (e.detail > 0) play() },
    onContextMenu: (e: MouseEvent) => { e.preventDefault(); more() },
  }
}

export const Card = (props: { channel: Channel; list: () => Channel[]; onFocus?: (c: Channel) => void; default?: boolean; square?: boolean }) => {
  let host: HTMLDivElement | undefined
  const [over, setOver] = createSignal(false)
  const c = () => props.channel
  const hover = (e: PointerEvent) => {
    if (over() || e.pointerType !== 'mouse' || modality() !== 'pointer') return
    setOver(true)
    wantPreview(c(), () => host, 'over')
  }
  const live = () => preview.channel === c().id && preview.playing && over()
  return (
    <button
      type="button" class="card" classList={{ 'is-over': over(), 'is-live': live() }} data-f data-id={c().id}
      data-default={props.default ? '' : undefined}
      aria-label={`${c().title}${c().now ? `, ${c().now!.title}` : ''}`}
      {...pressable(() => watch(c(), props.list()), () => setDetails({ channel: c() }))}
      onFocus={() => props.onFocus?.(c())}
      onPointerEnter={hover} onPointerMove={hover}
      onPointerLeave={() => { if (over()) { setOver(false); dropPreview() } }}
    >
      <div class="card__art">
        <Art channel={c()} programme={c().now} />
        <div class="card__preview" ref={host} />
        <Show when={c().favourite}><Icon name="heart" class="card__heart" /></Show>
        <Show when={c().now}>{(p) => <Meter value={progress(p(), clock())} class="card__meter" />}</Show>
      </div>
      <div class="card__text">
        <span class="card__channel">{c().title}<Show when={c().quality}><i>{c().quality}</i></Show></span>
        <span class="card__title">{c().now ? headline(c()) : c().guided ? 'Nothing listed right now' : c().group}</span>
        <Show when={c().now}>{(p) => <span class="card__left">{left(p(), clock())}</span>}</Show>
      </div>
    </button>
  )
}

export const Row = (props: { row: HomeRow; near: boolean; onFocus: (c: Channel) => void; onAll?: () => void; default?: boolean }) => {
  let rail: HTMLDivElement | undefined
  const page = (step: number) => rail?.scrollBy({ left: rail.clientWidth * 0.8 * step, behavior: 'smooth' })
  return (
    <section class="row" data-snap>
      <h2 class="row__title">{props.row.title}</h2>
      <div class="row__rail" data-nav="row" data-closed data-scroll="x" ref={rail}>
        <Show when={props.near}>
          <For each={props.row.items}>
            {(channel, i) => <Card channel={channel} list={() => props.row.items} onFocus={props.onFocus} default={props.default && i() === 0} />}
          </For>
          <Show when={props.onAll}>
            <button type="button" class="card card--all" data-f onClick={() => props.onAll!()}>
              <div class="card__art"><Icon name="guide" /><span>All of {props.row.title}</span></div>
            </button>
          </Show>
        </Show>
      </div>
      <button type="button" class="row__arrow row__arrow--left" tabindex="-1" aria-label="Scroll back" onClick={() => page(-1)}>‹</button>
      <button type="button" class="row__arrow row__arrow--right" tabindex="-1" aria-label="Scroll on" onClick={() => page(1)}>›</button>
    </section>
  )
}
