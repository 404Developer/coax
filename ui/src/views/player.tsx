import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js'
import type { Channel, Programme } from '../engine/types'
import { Button, Icon, Loop, Mark, Meter, Tags } from '../components/brand'
import { Playback } from '../components/facts'
import { progress, span, time } from '../format'
import { focus, focusFirst, nearest } from '../nav/focus'
import { onAction, type Action } from '../nav/keys'
import type { TileState } from '../playback/manager'
import { split } from '../playback/wall'
import {
  back, call, channelOn, clock, details, enterPip, focusTile, front, lastChannel, lastWatched, main, modality, multi, muted, openGuide, openPicker, openPlayer, picking, platform, player, playing, previous,
  removeTile, revision, setDetails, setSolo, setVolume, solo, state, stopWatching, theatre, tiles, toggleFavourite, toggleMute, watch, zap,
} from '../store'

const HIDE_AFTER = 5000

/** Every channel on screen, each in its own part of it. */
export const Wall = (props: { small?: boolean; children?: (tile: TileState) => JSX.Element }) => {
  let root!: HTMLDivElement
  const [ratio, setRatio] = createSignal(16 / 9)
  const measure = () => { if (root.clientHeight) setRatio(root.clientWidth / root.clientHeight) }
  onMount(() => {
    measure()
    window.addEventListener('resize', measure)
    onCleanup(() => window.removeEventListener('resize', measure))
  })
  const parts = createMemo(() => split(tiles.length, ratio()))
  const alone = () => solo() && multi()
  const place = (tile: TileState, i: number) => {
    const { left, top, width, height } = parts()[i] ?? { left: 0, top: 0, width: 1, height: 1 }
    if (alone() && tile.id === front()) return { left: '0', top: '0', width: '100%', height: '100%' }
    // The others keep playing out of sight, at the size they come back to.
    return { left: `${(alone() ? left + 2 : left) * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` }
  }
  return (
    <div class="wall" classList={{ 'wall--many': multi() && !alone(), 'wall--small': props.small }} ref={root}>
      <For each={tiles}>
        {(tile, i) => {
          let host!: HTMLDivElement
          onMount(() => createEffect(() => player.attach(tile.id, host, props.small ? 'over' : multi() ? 'tile' : 'cover')))
          return (
            <div class="tile" classList={{ 'is-front': tile.id === front() }} style={place(tile, i())}>
              <div class="tile__video" classList={{ theatre__video: !props.small }} ref={host} />
              {props.children?.(tile)}
            </div>
          )
        }}
      </For>
    </div>
  )
}

/** What sits on a channel while several share the screen: the ring, its name and its troubles. */
const TileCover = (props: { tile: TileState; onSolo: () => void }) => {
  const channel = () => channelOn(props.tile)
  const waiting = () => props.tile.phase === 'opening' || props.tile.phase === 'retrying' || (props.tile.phase === 'playing' && props.tile.buffering && !props.tile.paused)
  const failed = () => props.tile.phase === 'failed'
  const heard = () => props.tile.id === front()
  const press = (e: MouseEvent) => {
    const byKey = e.detail === 0
    focusTile(props.tile)
    if (failed()) void player.retry()
    else if (byKey) props.onSolo()
  }
  return (
    <>
      <button
        type="button" class="tile__cover" data-f data-tile={props.tile.id} aria-label={`${channel()?.title ?? 'Channel'}${heard() ? ', with sound' : ''}`}
        onFocus={() => focusTile(props.tile)} onClick={press} onDblClick={() => { if (!failed()) props.onSolo() }}
      >
        <Show when={waiting()}><Loop /></Show>
        <Show when={props.tile.phase === 'playing' && props.tile.paused}><span class="tile__trouble"><b>Paused</b></span></Show>
        <Show when={props.tile.phase === 'playing' && props.tile.soundOnly && !props.tile.paused}><span class="tile__trouble"><b>Sound only</b></span></Show>
        <Show when={failed()}>
          <span class="tile__trouble"><b>{channel()?.title} can’t play</b>{props.tile.error?.message}<i>{modality() === 'keys' ? 'Press OK to try again' : 'Click to try again'}</i></span>
        </Show>
      </button>
      <div class="tile__label">
        <Show when={heard()}><Icon name={muted() || state.prefs.volume === 0 ? 'muted' : 'volume'} /></Show>
        <span>{channel()?.number}</span>{channel()?.title}
      </div>
      <Show when={modality() === 'pointer'}>
        <button type="button" class="tile__close" tabindex="-1" aria-label={`Remove ${channel()?.title}`} title="Remove from multiview" onClick={() => removeTile(props.tile)}><Icon name="close" /></button>
      </Show>
    </>
  )
}

export const Theatre = () => {
  let root!: HTMLDivElement
  const channel = () => playing()!
  const [shown, setShown] = createSignal(true)
  const [menu, setMenu] = createSignal<'audio' | 'subtitles' | null>(null)
  const [typed, setTyped] = createSignal('')
  /** Several channels share the screen, so the controls stay small and arrows move between them. */
  const many = () => multi() && !solo()
  const problem = () => main.phase === 'failed' && !many()
  const tile = (id = front()) => root.querySelector<HTMLElement>(`[data-tile="${id}"]`)
  const home = () => focus(many() ? tile() : root.querySelector<HTMLElement>('[data-default]'))
  // The card that opened the player goes stale; keep asking what's on.
  const [info] = createResource(() => [channel()?.id, Math.floor(clock() / 60)] as const, ([id]) => (id ? call<{ channel: Channel; programmes: Programme[] }>('schedule', { id }).catch(() => null) : null))
  const current = () => info.latest?.channel.id === channel()?.id ? info.latest?.channel.now : channel()?.now
  const next = () => info.latest?.channel.id === channel()?.id ? info.latest?.channel.next : channel()?.next

  const [last] = createResource(() => [channel()?.id, revision()], lastWatched)

  let timer: ReturnType<typeof setTimeout>
  const wake = () => {
    setShown(true)
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (menu() || details() || picking() || (!many() && (main.phase !== 'playing' || main.paused))) return
      setShown(false)
      if (many() && modality() === 'keys') focus(tile())
    }, HIDE_AFTER)
  }
  onMount(() => { wake(); home() })
  onCleanup(() => { clearTimeout(timer); document.body.classList.remove('is-idle') })
  // A channel came or went, or one took the whole screen.
  createEffect(on([() => tiles.length, solo], () => { wake(); queueMicrotask(() => { if (!details() && !picking()) problem() ? focusFirst(root.querySelector<HTMLElement>('.problem') ?? root) : home() }) }, { defer: true }))
  createEffect(on([picking, details], ([a, b]) => { if (!a && !b) queueMicrotask(() => { if (!root.contains(document.activeElement)) home() }) }, { defer: true }))
  createEffect(on(() => [main.phase, main.paused, channel()?.id], wake))
  createEffect(on(problem, (failed) => queueMicrotask(() => {
    if (details() || picking()) return
    if (failed) focusFirst(root.querySelector<HTMLElement>('.problem') ?? root)
    else if (!root.contains(document.activeElement)) home()
  })))
  createEffect(() => { root.classList.toggle('is-idle', !shown()); document.body.classList.toggle('is-idle', !shown()) })

  const pauseToggle = () => player.control((m) => (main.paused ? m.play() : m.pause()))
  /** The key leaves full screen first; the button on screen does both at once. */
  const leave = async (straight = false) => {
    if (solo() && multi()) return setSolo(false)
    if ((await platform.fullscreen?.leave()) && !straight) return
    // A second press may have got here first.
    if (theatre()) back()
  }
  const BackButton = () => <Show when={!platform.tv}><Button label="Back" icon="back" mouse onPress={() => void leave(true)} /></Show>
  /** Arrows move the ring between channels, and down from the last row to the controls. */
  const steer = (direction: 'up' | 'down' | 'left' | 'right') => {
    const here = document.activeElement as HTMLElement | null
    if (!here?.matches('.tile__cover')) return direction === 'up' && !!here?.closest('.wallbar') && focus(tile())
    const next = nearest(here, Array.from(root.querySelectorAll<HTMLElement>('.tile__cover')), direction)
    if (next) return focus(next)
    if (direction === 'down') focusFirst(root.querySelector<HTMLElement>('.wallbar')!)
    return true
  }
  let digits: ReturnType<typeof setTimeout>
  const digit = (n: string) => {
    // No channel number starts with 0, so on its own it is the way back.
    if (n === '0' && !typed()) return void lastChannel()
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
    if (details() || picking()) return false
    if (menu()) {
      if (action !== 'back') return false
      setMenu(null)
      home()
      return true
    }
    const hidden = !shown() && !problem()
    if (action.startsWith('digit')) return digit(action.slice(5)), true
    if (many() && ['up', 'down', 'left', 'right', 'ok'].includes(action)) {
      wake()
      return action === 'ok' ? false : steer(action as Extract<Action, 'up'>)
    }
    switch (action) {
      case 'back': if (hidden || solo() || (main.phase !== 'playing' && !many())) void leave(); else { setShown(false); if (modality() === 'pointer') void leave() } return true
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
      case 'guide': openGuide(); return true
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
    <div class="theatre" data-scope ref={root} onPointerMove={wake} onDblClick={(e) => { if (!(e.target as HTMLElement).closest('button, input')) void platform.fullscreen?.toggle() }}>
      <Wall>{(t) => <Show when={many()}><TileCover tile={t} onSolo={() => setSolo(true)} /></Show>}</Wall>
      <Show when={!many() && (main.phase === 'opening' || main.phase === 'retrying' || (main.phase === 'playing' && main.buffering && !main.paused))}>
        <div class="theatre__wait"><Loop /><p>{main.phase !== 'retrying' ? '' : main.away ? 'The channel has stopped. Coax keeps trying.' : 'Reconnecting'}</p></div>
      </Show>
      <Show when={!many() && main.phase === 'playing' && main.soundOnly}><div class="theatre__wait"><Mark class="theatre__mark" /><p>Sound only. This device can’t show a picture for this channel.</p></div></Show>
      <Show when={problem()}>
        <div class="problem" data-scope data-nav="row">
          <h2>{main.error?.kind === 'limit' ? 'Every connection is in use' : main.error?.kind === 'offline' ? 'No connection' : `${channel()?.title} can’t play right now`}</h2>
          <p>{main.error?.message}</p>
          <Show when={main.error?.kind === 'limit'}><p class="quiet">Stop playback on another device, or raise this source’s limit in Settings if your plan allows more.</p></Show>
          <div class="buttons">
            <Button label="Try again" kind="primary" default onPress={() => void player.retry()} />
            <Button label="Next channel" onPress={() => void zap(1)} />
            <Button label="TV guide" onPress={openGuide} />
            <Show when={multi()} fallback={<Button label="Keep browsing" onPress={stopWatching} />}><Button label="Back to multiview" onPress={() => setSolo(false)} /></Show>
          </div>
        </div>
      </Show>
      <Show when={state.prefs.playbackInfo && !problem()}><Playback /></Show>
      <Show when={typed()}><div class="theatre__digits">{typed()}</div></Show>
      <Show when={many()}>
        <div class="wallbar" aria-hidden={!shown()}>
          <p><b>{channel()?.title}</b>{current()?.title}</p>
          <div class="controls" data-nav="row" data-closed>
            <BackButton />
            <Button label="TV guide" icon="guide" default onPress={openGuide} />
            <Button label="Choose channels" icon="multi" onPress={() => openPicker()} />
            <Button label="Enlarge" icon="enlarge" onPress={() => setSolo(true)} />
            <Button label="Remove" icon="close" onPress={() => { const t = tiles.find((x) => x.id === front()); if (t) removeTile(t) }} />
            <Button label={muted() ? 'Unmute' : 'Mute'} icon={muted() || state.prefs.volume === 0 ? 'muted' : 'volume'} kind="round" onPress={toggleMute} />
            <Volume />
            <Button label="Mini player" icon="mini" kind="round" onPress={back} />
            <PipButton />
            <Show when={platform.fullscreen}><Button label="Full screen" icon="full" kind="round" onPress={() => void platform.fullscreen!.toggle()} /></Show>
          </div>
        </div>
      </Show>
      <Show when={!many()}><div class="osd" aria-hidden={!shown()}>
        <div class="osd__top">
          <div class="controls" data-nav="row">
            <BackButton />
            <Show when={player.capacity > 1}>
              <Show when={multi()} fallback={<Button label="Multiview" icon="multi" onPress={() => openPicker()} />}><Button label={`Show all ${tiles.length}`} icon="multi" onPress={() => setSolo(false)} /></Show>
            </Show>
          </div>
          <Mark /><span>{time(clock())}</span>
        </div>
        <div class="osd__bottom">
          <p class="osd__channel"><span>{channel()?.number}</span>{channel()?.title}</p>
          <div class="osd__tags">
            <button type="button" class="live" classList={{ 'is-behind': main.behind > 8 }} tabindex="-1" onClick={() => player.control((m) => m.live())}>{main.behind > 8 ? `${main.behind} s behind` : 'Live'}</button>
            <Tags items={[channel()?.quality, main.converted, main.silent && 'No sound: format not supported here']} />
          </div>
          <Show when={state.prefs.explainConversion && main.why}><p class="osd__why">{main.why}</p></Show>
          <h1>{current()?.title ?? channel()?.title}</h1>
          <p class="osd__when">{current() ? [span(current()!), current()!.episode].filter(Boolean).join(' · ') : channel()?.group}</p>
          <Meter value={current() ? progress(current()!, clock()) : 1} knob={!!current()} />
          <div class="osd__row">
            <div class="controls" data-nav="row">
              <Button label="Last channel" icon="last" kind="round" disabled={!last.latest} onPress={() => void lastChannel()} />
              <Button label="Back 10 seconds" icon="back10" kind="round" disabled={main.rewindable < 5} onPress={() => player.control((m) => m.seek(-10))} />
              <Button label={main.paused ? 'Play' : 'Pause'} icon={main.paused ? 'play' : 'pause'} kind="ring" default onPress={pauseToggle} />
              <Button label="Go to live" icon="live" kind="round" disabled={main.behind <= 8} onPress={() => player.control((m) => m.live())} />
              <Show when={main.subtitles.length}><Button label="Subtitles" icon="cc" kind="round" active={main.subtitles.some((t) => t.active)} onPress={() => setMenu('subtitles')} /></Show>
              <Show when={main.audio.length > 1}><Button label="Audio" icon="audio" kind="round" onPress={() => setMenu('audio')} /></Show>
              <Button label={muted() ? 'Unmute' : 'Mute'} icon={muted() || state.prefs.volume === 0 ? 'muted' : 'volume'} kind="round" onPress={toggleMute} />
              <Volume />
              <Button label="Mini player" icon="mini" kind="round" onPress={back} />
              <PipButton />
              <Button label={channel()?.favourite ? 'Saved' : 'Save channel'} icon="heart" kind="round" active={channel()?.favourite} onPress={() => void toggleFavourite(channel())} />
              <Button label="TV guide" icon="guide" kind="round" onPress={openGuide} />
              <Show when={platform.fullscreen}><Button label="Full screen" icon="full" kind="round" onPress={() => void platform.fullscreen!.toggle()} /></Show>
            </div>
            <Show when={next()}>
              {(n) => <button type="button" class="upnext" data-f onClick={() => setDetails({ channel: channel(), programme: n() })}><span>Up next</span><b>{n().title}</b><i>{time(n().start)}</i></button>}
            </Show>
          </div>
        </div>
      </div></Show>
      <Show when={menu()}>
        {(kind) => {
          let panel!: HTMLDivElement
          onMount(() => focusFirst(panel))
          const pick = (id: string | null) => { player.control((m) => m.select(kind(), id)); setMenu(null); home() }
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

/** The one inside Coax is the mini player; this one stays on top of everything else. */
const PipButton = () => <Show when={platform.pip}><Button label="Picture in picture" icon="pip" kind="round" onPress={() => void enterPip()} /></Show>

const Volume = () => (
  <Show when={!platform.tv}>
    <input class="volume" type="range" min="0" max="1" step="0.05" aria-label="Volume" value={muted() ? 0 : state.prefs.volume} onInput={(e) => void setVolume(Number(e.currentTarget.value))} />
  </Show>
)

/** Keeps what is playing in a corner while the viewer browses. */
export const Dock = () => {
  // The corner always shows everything that is on.
  onMount(() => setSolo(false))
  return (
    <aside class="dock" aria-label={`Playing ${playing()?.title}`}>
      <button type="button" class="dock__video" tabindex="-1" aria-label="Back to full screen" onClick={openPlayer}>
        <Wall small />
        <Show when={!multi() && (main.phase === 'opening' || main.phase === 'retrying')}><Loop /></Show>
        <Show when={!multi() && main.phase === 'failed'}><span>Stopped</span></Show>
      </button>
      <div class="dock__bar">
        <span><b>{playing()?.title}{multi() && ` and ${tiles.length - 1} more`}</b><Show when={modality() === 'keys' && !previous()}><small>Back stops it</small></Show></span>
        <Show when={modality() === 'pointer'}>
          <button type="button" tabindex="-1" aria-label={muted() ? 'Unmute' : 'Mute'} title={muted() ? 'Unmute' : 'Mute'} onClick={toggleMute}><Icon name={muted() || state.prefs.volume === 0 ? 'muted' : 'volume'} /></button>
          <Show when={platform.pip}><button type="button" tabindex="-1" aria-label="Picture in picture" title="Picture in picture" onClick={() => void enterPip()}><Icon name="pip" /></button></Show>
          <button type="button" tabindex="-1" aria-label="Stop" title="Stop" onClick={stopWatching}><Icon name="close" /></button>
        </Show>
      </div>
    </aside>
  )
}
