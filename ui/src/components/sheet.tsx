import { createResource, For, onCleanup, onMount, Show } from 'solid-js'
import type { Channel, Programme } from '../engine/types'
import { day, progress, span, time } from '../format'
import { focusFirst, resume } from '../nav/focus'
import { onAction } from '../nav/keys'
import { call, clock, openPicker, player, setDetails, setPrefs, state, toggleFavourite, watch, type Details } from '../store'
import { Art, Logo } from './art'
import { Button, Meter, Tags } from './brand'

/** Programme and channel details, with what's coming up. */
export const Sheet = (props: { details: Details }) => {
  let root!: HTMLDivElement
  const channel = () => props.details.channel
  const [schedule] = createResource(() => channel().id, (id) => call<{ channel: Channel; programmes: Programme[] }>('schedule', { id }))
  const shown = () => props.details.programme ?? channel().now
  const upcoming = () => (schedule()?.programmes ?? []).filter((p) => p.start > clock()).slice(0, 40)
  const live = () => !shown() || (shown()!.start <= clock() && shown()!.stop > clock())
  const group = () => `${channel().provider}|${channel().group}`
  const before = document.activeElement as HTMLElement | null
  onMount(() => focusFirst(root))
  onCleanup(() => (before?.isConnected ? before.focus({ preventScroll: true }) : queueMicrotask(resume)))
  onCleanup(onAction((action) => {
    if (action !== 'back') return false
    setDetails(null)
    return true
  }, 50))
  return (
    <div class="veil" onClick={(e) => e.target === e.currentTarget && setDetails(null)}>
      <div class="sheet" data-scope role="dialog" aria-label={shown()?.title ?? channel().title} ref={root}>
        <Art channel={channel()} programme={shown()} class="sheet__art" />
        <div class="sheet__body" data-scroll="y">
          <div class="sheet__channel"><Logo channel={channel()} /><span>{channel().number}</span>{channel().title}</div>
          <h2>{shown()?.title ?? channel().title}</h2>
          <Show when={shown()} fallback={<p class="quiet">This channel has no guide data.</p>}>
            {(p) => (
              <>
                <p class="meta">{[`${live() ? '' : `${day(p().start, clock())} `}${span(p())}`, p().episode, p().category].filter(Boolean).join(' · ')}</p>
                <Show when={live()}><Meter value={progress(p(), clock())} /></Show>
                <Show when={p().subtitle}><p class="sheet__subtitle">{p().subtitle}</p></Show>
                <p class="sheet__desc">{p().desc ?? ''}</p>
              </>
            )}
          </Show>
          <div class="tags"><Tags items={[channel().quality, channel().region, shown()?.isNew && 'New']} /></div>
          <div class="buttons" data-nav="row">
            <Button label={live() ? 'Watch live' : `Watch ${channel().title} now`} icon="play" kind="primary" default onPress={() => watch(channel())} />
            <Button label={channel().favourite ? 'Saved' : 'Save channel'} icon="heart" active={channel().favourite} onPress={() => void toggleFavourite(channel())} />
            <Show when={player.capacity > 1}><Button label="Add to multiview" icon="multi" onPress={() => openPicker(channel())} /></Show>
            <Button label={`Hide ${channel().group}`} onPress={() => { setDetails(null); void setPrefs({ hiddenGroups: [...state.prefs.hiddenGroups, group()] }) }} />
          </div>
          <Show when={upcoming().length}>
            <h3>Coming up</h3>
            <For each={upcoming()}>
              {(p, i) => (
                <button type="button" class="line" data-f onClick={() => setDetails({ channel: channel(), programme: p })}>
                  <span class="line__time">
                    <Show when={i() === 0 || day(p.start, clock()) !== day(upcoming()[i() - 1].start, clock())}><b>{day(p.start, clock())}</b></Show>
                    {time(p.start)}
                  </span>
                  <span class="line__title">{p.title}</span>
                  <span class="line__more">{p.episode ?? p.category ?? ''}</span>
                </button>
              )}
            </For>
          </Show>
        </div>
      </div>
    </div>
  )
}
