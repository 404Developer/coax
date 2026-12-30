import { createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'
import { Portal } from 'solid-js/web'
import { onAction } from '../nav/keys'
import { lastChannel, leavePip, main, multi, muted, platform, player, playing, setVolume, state, stopWatching, tiles, toggleMute, zap } from '../store'
import { Wall } from '../views/player'
import { Icon, Loop, type IconName } from './brand'

const HIDE_AFTER = 2500

/** All there is of Coax while its window is small. */
export const Pip = (props: { children?: JSX.Element }) => {
  const [awake, setAwake] = createSignal(true)
  let timer: ReturnType<typeof setTimeout>
  const wake = () => {
    setAwake(true)
    clearTimeout(timer)
    timer = setTimeout(() => setAwake(false), HIDE_AFTER)
  }
  onMount(wake)
  onCleanup(() => clearTimeout(timer))
  const failed = () => !multi() && main.phase === 'failed'
  const waiting = () => !multi() && (main.phase === 'opening' || main.phase === 'retrying' || (main.phase === 'playing' && main.buffering && !main.paused))
  const pause = () => player.control((m) => (main.paused ? m.play() : m.pause()))

  // Every key is for the picture: the pages behind can't be seen.
  onCleanup(onAction((action) => {
    wake()
    switch (action) {
      case 'back': case 'pip': void leavePip(); break
      case 'fullscreen': void leavePip().then(() => platform.fullscreen?.enter()); break
      case 'up': case 'chup': void zap(-1); break
      case 'down': case 'chdown': void zap(1); break
      case 'last': case 'digit0': void lastChannel(); break
      case 'playpause': pause(); break
      case 'play': player.control((m) => m.play()); break
      case 'pause': player.control((m) => m.pause()); break
      case 'rewind': player.control((m) => m.seek(-10)); break
      case 'forward': player.control((m) => m.seek(10)); break
      case 'mute': toggleMute(); break
      case 'volup': void setVolume(state.prefs.volume + 0.05); break
      case 'voldown': void setVolume(state.prefs.volume - 0.05); break
      case 'stop': stopWatching(); break
    }
    return true
  }, 40))

  const Tool = (own: { label: string; icon: IconName; onPress: () => void }) => (
    <button type="button" tabindex="-1" aria-label={own.label} title={own.label} onClick={() => own.onPress()}><Icon name={own.icon} /></button>
  )
  return (
    <Portal>
      <section
        class="pip" classList={{ 'is-awake': awake() || failed() || main.paused }} aria-label={`Picture in picture: ${playing()?.title}`}
        onPointerMove={wake} onPointerLeave={() => setAwake(false)}
        onMouseDown={(e) => { if (e.button === 0 && !(e.target as Element).closest('button')) platform.pip!.drag() }}
      >
        <Wall small />
        <Show when={waiting()}><div class="pip__middle"><Loop /></div></Show>
        <Show when={failed()}>
          <div class="pip__middle"><b>{playing()?.title} can’t play right now</b><button type="button" class="pip__again" tabindex="-1" onClick={() => void player.retry()}>Try again</button></div>
        </Show>
        <div class="pip__top">
          <span>{playing()?.title}{multi() && ` and ${tiles.length - 1} more`}</span>
          <Tool label="Back to Coax" icon="enlarge" onPress={() => void leavePip()} />
          <Tool label="Stop" icon="close" onPress={stopWatching} />
        </div>
        <div class="pip__bottom">
          <Tool label="Previous channel" icon="previous" onPress={() => void zap(-1)} />
          <Tool label={main.paused ? 'Play' : 'Pause'} icon={main.paused ? 'play' : 'pause'} onPress={pause} />
          <Tool label="Next channel" icon="next" onPress={() => void zap(1)} />
          <Tool label={muted() ? 'Unmute' : 'Mute'} icon={muted() || state.prefs.volume === 0 ? 'muted' : 'volume'} onPress={toggleMute} />
        </div>
        {props.children}
      </section>
    </Portal>
  )
}
