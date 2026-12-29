import { createSignal, For, Show } from 'solid-js'
import type { Channel, HomeRow } from '../engine/types'
import { headline, left, progress } from '../format'
import { clock, dropPreview, modality, preview, setDetails, wantPreview, watch } from '../store'
import { isRepeat, pressOrHold } from '../nav/keys'
import { Art } from './art'
import { Icon, Meter } from './brand'

/** Holding OK (or right-click) opens details instead of playing. */
export function pressable(play: () => void, more: () => void) {
  const ok = pressOrHold(play, more)
  return {
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      ok.down(e.timeStamp, isRepeat(e))
    },
    onKeyUp: (e: KeyboardEvent) => { if (e.key === 'Enter') ok.up(e.timeStamp) },
    onBlur: ok.cancel,
    onClick: (e: MouseEvent) => { if (e.detail > 0) play() },
    onContextMenu: (e: MouseEvent) => { e.preventDefault(); more() },
  }
}

/** For choosing channels instead of playing them: a channel's place among the chosen, from 1, or 0. */
export interface Picking { place: (c: Channel) => number; toggle: (c: Channel) => void }

export const Card = (props: { channel: Channel; list: () => Channel[]; onFocus?: (c: Channel) => void; default?: boolean; pick?: Picking }) => {
  let host: HTMLDivElement | undefined
  const [over, setOver] = createSignal(false)
  const c = () => props.channel
  const hover = (e: PointerEvent) => {
    if (over() || e.pointerType !== 'mouse' || modality() !== 'pointer') return
    setOver(true)
    if (!props.pick) wantPreview(c(), () => host, 'over')
  }
  const place = () => props.pick?.place(c()) ?? 0
  const live = () => preview.channel === c().id && preview.playing && over()
  return (
    <button
      type="button" class="card" classList={{ 'is-over': over(), 'is-live': live(), 'is-picked': place() > 0 }} data-f data-id={c().id}
      data-default={props.default ? '' : undefined}
      aria-label={`${c().title}${c().now ? `, ${c().now!.title}` : ''}`}
      aria-pressed={props.pick ? place() > 0 : undefined}
      {...pressable(() => (props.pick ? props.pick.toggle(c()) : watch(c(), props.list())), () => (props.pick ? props.pick.toggle(c()) : setDetails({ channel: c() })))}
      onFocus={() => props.onFocus?.(c())}
      onPointerEnter={hover} onPointerMove={hover}
      onPointerLeave={() => { if (over()) { setOver(false); dropPreview() } }}
    >
      <div class="card__art">
        <Art channel={c()} programme={c().now} />
        <div class="card__preview" ref={host} />
        <Show when={place()}><b class="card__place">{place()}</b></Show>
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
