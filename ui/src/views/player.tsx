import { createEffect, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js'
import type { Channel, Programme } from '../engine/types'
import { Button, Loop, Mark, Meter, Tags } from '../components/brand'
import { progress, span, time } from '../format'
import { focus, focusFirst } from '../nav/focus'
import { onAction } from '../nav/keys'
import {
  call, clock, details, go, main, modality, muted, platform, player, playing, setDetails, setTheatre, setVolume, state, stopWatching,
  toggleFavourite, toggleMute, watch, zap,
} from '../store'

const HIDE_AFTER = 5000

export const Theatre = () => {
  let root!: HTMLDivElement
  let host!: HTMLDivElement
  const channel = () => playing()!
  const [shown, setShown] = createSignal(true)
  const [menu, setMenu] = createSignal<'audio' | 'subtitles' | null>(null)
  const [typed, setTyped] = createSignal('')
  // The card that opened the player goes stale; keep asking what's on.
  const [info] = createResource(() => [channel()?.id, Math.floor(clock() / 60)] as const, ([id]) => (id ? call<{ channel: Channel; programmes: Programme[] }>('schedule', { id }).catch(() => null) : null))
  const current = () => info.latest?.channel.id === channel()?.id ? info.latest?.channel.now : channel()?.now
  const next = () => info.latest?.channel.id === channel()?.id ? info.latest?.channel.next : channel()?.next

  let timer: ReturnType<typeof setTimeout>
  const wake = () => {
    setShown(true)
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (main.phase === 'playing' && !main.paused && !menu() && !details()) setShown(false)
    }, HIDE_AFTER)
  }
  onMount(() => {
    player.attachMain(host, 'cover')
    wake()
    focus(root.querySelector<HTMLElement>('[data-default]'))
  })
  onCleanup(() => clearTimeout(timer))
  createEffect(on(() => [main.phase, main.paused, channel()?.id], wake))
  createEffect(on(() => main.phase, (phase) => { if (phase === 'failed') queueMicrotask(() => focusFirst(root.querySelector<HTMLElement>('.problem') ?? root)) }))
  createEffect(() => root.classList.toggle('is-idle', !shown()))

  const pauseToggle = () => player.control((m) => (main.paused ? m.play() : m.pause()))
  const leave = async () => {
    if (await platform.fullscreen?.leave()) return
    setTheatre(false)
  }
  let digits: ReturnType<typeof setTimeout>
  const digit = (n: string) => {
    setTyped((t) => (t + n).slice(-5))
    clearTimeout(digits)
    digits = setTimeout(async () => {
      const found = await call<Channel | null>('number', { number: Number(typed()), provider: channel().provider })
      setTyped('')
      if (found) watch(found)
    }, 1500)
  }
  onCleanup(() => clearTimeout(digits))

  onCleanup(onAction((action) => {
    if (details()) return false
    if (menu()) {
      if (action !== 'back') return false
      setMenu(null)
      focusFirst(root)
      return true
    }
    const hidden = !shown() && main.phase !== 'failed'
    if (action.startsWith('digit')) return digit(action.slice(5)), true
    switch (action) {
      case 'back': if (hidden || main.phase !== 'playing') void leave(); else { setShown(false); if (modality() === 'pointer') void leave() } return true
      case 'chup': void zap(-1); wake(); return true
      case 'chdown': void zap(1); wake(); return true
      case 'playpause': pauseToggle(); wake(); return true
      case 'play': player.control((m) => m.play()); wake(); return true
      case 'pause': player.control((m) => m.pause()); wake(); return true
      case 'stop': stopWatching(); return true
      case 'rewind': player.control((m) => m.seek(-10)); wake(); return true
      case 'forward': player.control((m) => m.seek(10)); wake(); return true
      case 'mute': toggleMute(); wake(); return true
      case 'volup': void setVolume(state.prefs.volume + 0.05); wake(); return true
      case 'voldown': void setVolume(state.prefs.volume - 0.05); wake(); return true
      case 'fullscreen': void platform.fullscreen?.toggle(); return true
      case 'guide': go('guide'); return true
      case 'info': setDetails({ channel: { ...channel(), now: current() } }); return true
      case 'up': case 'down':
        if (!hidden) { wake(); return false }
        void zap(action === 'up' ? -1 : 1)
        wake()
        return true
      case 'ok': case 'left': case 'right':
        if (!hidden) { wake(); return false }
        wake()
        focus(root.querySelector<HTMLElement>('[data-default]'))
        return true
      default: return false
    }
  }, 20))

  return (
    <div class="theatre" data-scope ref={root} onPointerMove={wake} onDblClick={() => void platform.fullscreen?.toggle()}>
      <div class="theatre__video" ref={host} />
      <Show when={main.phase === 'opening' || main.phase === 'retrying' || (main.phase === 'playing' && main.buffering && !main.paused)}>
        <div class="theatre__wait"><Loop /><p>{main.phase === 'retrying' ? 'Reconnecting' : ''}</p></div>
      </Show>
      <Show when={main.phase === 'playing' && main.soundOnly}><div class="theatre__wait"><Mark class="theatre__mark" /><p>Sound only. This device can’t show a picture for this channel.</p></div></Show>
      <Show when={main.phase === 'failed'}>
        <div class="problem" data-nav="row">
          <h2>{main.error?.kind === 'limit' ? 'Every connection is in use' : main.error?.kind === 'offline' ? 'No connection' : `${channel()?.title} can’t play right now`}</h2>
          <p>{main.error?.message}</p>
          <Show when={main.error?.kind === 'limit'}><p class="quiet">Stop playback on another device, or raise this source’s limit in Settings if your plan allows more.</p></Show>
          <div class="buttons">
            <Button label="Try again" kind="primary" default onPress={() => void player.retry()} />
            <Button label="Next channel" onPress={() => void zap(1)} />
            <Button label="Keep browsing" onPress={stopWatching} />
          </div>
        </div>
      </Show>
      <Show when={typed()}><div class="theatre__digits">{typed()}</div></Show>
      <div class="osd" aria-hidden={!shown()}>
        <div class="osd__top"><Mark /><span>{time(clock())}</span></div>
        <div class="osd__bottom">
          <p class="osd__channel"><span>{channel()?.number}</span>{channel()?.title}</p>
          <div class="osd__tags">
            <button type="button" class="live" classList={{ 'is-behind': main.behind > 8 }} tabindex="-1" onClick={() => player.control((m) => m.live())}>{main.behind > 8 ? `${main.behind} s behind` : 'Live'}</button>
            <Tags items={[channel()?.quality, main.converted, main.silent && 'No sound: format not supported here']} />
          </div>
          <h1>{current()?.title ?? channel()?.title}</h1>
          <p class="osd__when">{current() ? [span(current()!), current()!.episode].filter(Boolean).join(' · ') : channel()?.group}</p>
          <Meter value={current() ? progress(current()!, clock()) : 1} knob={!!current()} />
          <div class="osd__row">
            <div class="controls" data-nav="row">
              <Button label="Back 10 seconds" icon="back10" kind="round" disabled={main.rewindable < 5} onPress={() => player.control((m) => m.seek(-10))} />
              <Button label={main.paused ? 'Play' : 'Pause'} icon={main.paused ? 'play' : 'pause'} kind="ring" default onPress={pauseToggle} />
              <Button label="Go to live" icon="live" kind="round" disabled={main.behind <= 8} onPress={() => player.control((m) => m.live())} />
              <Show when={main.subtitles.length}><Button label="Subtitles" icon="cc" kind="round" active={main.subtitles.some((t) => t.active)} onPress={() => setMenu('subtitles')} /></Show>
              <Show when={main.audio.length > 1}><Button label="Audio" icon="audio" kind="round" onPress={() => setMenu('audio')} /></Show>
              <Button label={muted() ? 'Unmute' : 'Mute'} icon={muted() || state.prefs.volume === 0 ? 'muted' : 'volume'} kind="round" onPress={toggleMute} />
              <Show when={!platform.tv}>
                <input class="volume" type="range" min="0" max="1" step="0.05" aria-label="Volume" value={muted() ? 0 : state.prefs.volume} onInput={(e) => void setVolume(Number(e.currentTarget.value))} />
              </Show>
              <Button label="Mini player" icon="pip" kind="round" onPress={() => setTheatre(false)} />
              <Button label={channel()?.favourite ? 'Saved' : 'Save channel'} icon="heart" kind="round" active={channel()?.favourite} onPress={() => void toggleFavourite(channel())} />
              <Button label="TV guide" icon="guide" kind="round" onPress={() => go('guide')} />
              <Show when={platform.fullscreen}><Button label="Full screen" icon="full" kind="round" onPress={() => void platform.fullscreen!.toggle()} /></Show>
            </div>
            <Show when={next()}>
              {(n) => <button type="button" class="upnext" data-f onClick={() => setDetails({ channel: channel(), programme: n() })}><span>Up next</span><b>{n().title}</b><i>{time(n().start)}</i></button>}
            </Show>
          </div>
        </div>
      </div>
      <Show when={menu()}>
        {(kind) => {
          let panel!: HTMLDivElement
          onMount(() => focusFirst(panel))
          const pick = (id: string | null) => { player.control((m) => m.select(kind(), id)); setMenu(null); focusFirst(root) }
          return (
            <div class="menu" data-scope ref={panel}>
              <h3>{kind() === 'audio' ? 'Audio' : 'Subtitles'}</h3>
              <Show when={kind() === 'subtitles'}><button type="button" class="side__item" data-f onClick={() => pick(null)}>Off</button></Show>
              <For each={main[kind()]}>{(t) => <button type="button" class="side__item" classList={{ 'is-active': t.active }} data-f data-default={t.active ? '' : undefined} onClick={() => pick(t.id)}>{t.label}</button>}</For>
            </div>
          )
        }}
      </Show>
    </div>
  )
}

/** Keeps the main channel in a corner while the viewer browses. */
export const Dock = () => {
  let host!: HTMLDivElement
  onMount(() => player.attachMain(host, 'over'))
  return (
    <aside class="dock" aria-label={`Playing ${playing()?.title}`}>
      <button type="button" class="dock__video" tabindex="-1" aria-label="Back to full screen" onClick={() => setTheatre(true)}>
        <div ref={host} />
        <Show when={main.phase === 'opening' || main.phase === 'retrying'}><Loop /></Show>
        <Show when={main.phase === 'failed'}><span>Stopped</span></Show>
      </button>
      <div class="dock__bar">
        <span><b>{playing()?.title}</b><Show when={modality() === 'keys'}><small>Back stops it</small></Show></span>
        <Show when={modality() === 'pointer'}>
          <button type="button" tabindex="-1" aria-label={muted() ? 'Unmute' : 'Mute'} onClick={toggleMute}>{muted() ? 'Unmute' : 'Mute'}</button>
          <button type="button" tabindex="-1" aria-label="Stop" onClick={stopWatching}>Stop</button>
        </Show>
      </div>
    </aside>
  )
}
