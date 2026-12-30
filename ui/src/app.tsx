import { createEffect, createSignal, Match, on, onCleanup, onMount, Show, Switch } from 'solid-js'
import { Loop } from './components/brand'
import { Header, mouseBack } from './components/header'
import { PairPrompt } from './components/pairing'
import { PinPrompt } from './components/pin'
import { Pip } from './components/pip'
import { Sheet } from './components/sheet'
import { focus, focused, focusFirst, move, remember, resume } from './nav/focus'
import { actionOf, dispatch, isRepeat, onAction, watchKeys, type Action } from './nav/keys'
import { drowsiness } from './sleep'
import {
  arrival, back, background, clock, details, dropPreview, enterPip, go, lastChannel, leavePip, loadArrived, lockUp, main, modality, openGuide, openPlayer, pairCode, picking, pinAsk, pip, platform, playing, refreshStale, retryPreview, revision, setModality, state, stopWatching, theatre, toast, toggleMute, view,
} from './store'
import { Channels, Saved } from './views/channels'
import { Guide } from './views/guide'
import { Home } from './views/home'
import { Picker } from './views/picker'
import { Dock, Theatre } from './views/player'
import { Search } from './views/search'
import { Settings } from './views/settings'
import { Intro, Welcome } from './views/welcome'

/** Without a key press this long, and nothing playing, locked things close again. */
const LEFT_ALONE_MS = 30 * 60_000

const editing = () => document.activeElement instanceof HTMLInputElement && document.activeElement.type !== 'range'

/** Ends editing without losing the viewer's place on the page. */
function stopEditing(action: Action) {
  const input = document.activeElement as HTMLInputElement
  const handle = input.parentElement?.querySelector<HTMLElement>('.field__handle')
  if (handle) focus(handle)
  // On a computer the field itself is a stop for the arrow keys.
  else if (action === 'back' || !input.matches('[data-f]')) input.blur()
  // Back only closes the keyboard; the next one leaves the page.
  return action === 'back'
}

export const App = () => {
  const [intro, setIntro] = createSignal(state.prefs.intro || !state.providers.length)
  const [setup, setSetup] = createSignal(!state.providers.length)
  const [leaving, setLeaving] = createSignal(false)

  // Not the time of day, which a TV may correct while someone is watching.
  let touched = performance.now()
  const [sleep, setSleep] = createSignal<'asking' | 'stopped' | null>(null)
  const touch = () => { touched = performance.now(); setSleep(null) }
  createEffect(on(clock, () => {
    const idle = performance.now() - touched
    if (state.lock.open && !playing() && idle > LEFT_ALONE_MS) void lockUp()
    // A TV app in the background has stopped already.
    if (!playing() || (platform.tv && document.hidden)) return void setSleep((was) => (was === 'stopped' ? was : null))
    const mood = drowsiness(idle, state.prefs.sleepAfterMin)
    if (mood === 'asleep') stopWatching()
    setSleep(mood === 'asleep' ? 'stopped' : mood === 'asking' ? 'asking' : null)
  }, { defer: true }))
  /** The key that answers the sleep timer does nothing else. */
  const onAnswer = (event: KeyboardEvent) => {
    const asked = sleep() === 'asking'
    touch()
    if (!asked) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  const onKey = (event: KeyboardEvent) => {
    const typing = editing()
    const action = actionOf(event, typing)
    if (!action) return
    if (modality() !== 'keys' && !typing) setModality('keys')
    if (typing && action === 'ok') return
    if (typing && stopEditing(action)) return event.preventDefault()
    if (dispatch(action, isRepeat(event), event.timeStamp)) event.preventDefault()
  }
  // Leaving a channel for a menu or button ends its preview.
  const onFocus = (event: FocusEvent) => {
    const el = event.target as HTMLElement
    remember(el)
    if (modality() === 'keys' && !el.matches('.card:not(.card--all), .guide__grid')) dropPreview()
  }
  let last = [0, 0]
  const onPointer = (event: PointerEvent) => {
    // Layout changes under a resting mouse also fire move events.
    if (Math.abs(event.screenX - last[0]) + Math.abs(event.screenY - last[1]) < 4) return
    last = [event.screenX, event.screenY]
    touch()
    if (modality() !== 'pointer') { setModality('pointer'); dropPreview() }
  }
  /** The mouse's own Back button. */
  const onSide = (event: MouseEvent) => {
    if (event.button !== 3) return
    event.preventDefault()
    if (event.type === 'mouseup' && !setup() && !intro()) mouseBack()
  }
  onMount(() => {
    onCleanup(watchKeys(window))
    window.addEventListener('keydown', onAnswer, true)
    window.addEventListener('pointerdown', touch, true)
    window.addEventListener('mousedown', onSide)
    window.addEventListener('mouseup', onSide)
    window.addEventListener('keydown', onKey)
    window.addEventListener('focusin', onFocus)
    window.addEventListener('pointermove', onPointer, true)
    document.addEventListener('visibilitychange', () => { if (platform.tv) touch(); background(document.hidden) })
    if (!setup()) void refreshStale()
  })
  onCleanup(() => { window.removeEventListener('keydown', onAnswer, true); window.removeEventListener('pointerdown', touch, true); window.removeEventListener('mousedown', onSide); window.removeEventListener('mouseup', onSide); window.removeEventListener('keydown', onKey); window.removeEventListener('focusin', onFocus); window.removeEventListener('pointermove', onPointer, true) })
  createEffect(() => { document.body.dataset.modality = modality() })
  createEffect(() => { document.body.classList.toggle('in-theatre', theatre()) })
  // A preview turned away while the main channel was starting gets another go.
  createEffect(on(() => main.phase, (phase) => { if (phase === 'playing' && !theatre()) retryPreview() }, { defer: true }))
  createEffect(on([theatre, view], ([open, page], before) => {
    if (!before || open === before[0]) return
    if (open) dropPreview()
    // A page that has just opened finds its own place.
    else if (page === before[1]) queueMicrotask(resume)
  }))
  // However it stopped, a small window with nothing in it goes away.
  createEffect(on(playing, (channel) => { if (!channel) void leavePip(true) }, { defer: true }))
  createEffect(on(pip, (small) => { if (!small && !theatre()) queueMicrotask(resume) }, { defer: true }))
  platform.pip?.onagain(() => void leavePip())
  // On first run the welcome screen takes it from here.
  createEffect(on(arrival, (got) => { if (!got) return; setIntro(false); if (!setup()) loadArrived(got) }, { defer: true }))
  // New data can take away the very item the viewer was on.
  createEffect(on(revision, () => setTimeout(() => {
    if (modality() === 'keys' && !setup() && !theatre() && !details() && !picking() && !pinAsk() && !editing()) resume()
  }, 400), { defer: true }))
  createEffect(on(view, () => setTimeout(() => { if (!focused() && !editing()) focus(document.querySelector<HTMLElement>(`[data-tab="${view()}"]`)) }, 400), { defer: true }))

  onCleanup(onAction((action, repeat) => {
    if (setup()) {
      return ['up', 'down', 'left', 'right'].includes(action) ? move(action as 'up') : action === 'back' ? (platform.exit(), true) : repeat || press()
    }
    if (leaving() && action === 'back') { setLeaving(false); return true }
    switch (action) {
      case 'up': case 'down': case 'left': case 'right': return move(action) || true
      // Still held from whatever opened this; only a new press counts.
      case 'ok': return repeat || press()
      case 'last': if (!picking()) void lastChannel(); return true
      case 'guide': openGuide(); return true
      case 'search': go('search'); return true
      case 'mute': toggleMute(); return true
      case 'fullscreen': void platform.fullscreen?.toggle(); return true
      case 'pip': void enterPip(); return !!platform.pip
      case 'playpause': case 'play': if (playing()) openPlayer(); return !!playing()
      case 'stop': if (playing()) stopWatching(); return true
      case 'back': {
        if (back()) return true
        // Home, with nowhere left to go back to.
        if (modality() === 'pointer') return false
        if (playing()) { stopWatching(); return true }
        if (document.activeElement?.closest('.header')) {
          if (platform.tv) setLeaving(true)
          return true
        }
        return focus(document.querySelector<HTMLElement>(`[data-tab="${view()}"]`))
      }
      default: return false
    }
  }, 0))
  /** Cards handle Enter themselves to tell a press from a hold. */
  const press = () => {
    const el = focused()
    if (!el) return focusFirst()
    if (el.classList.contains('card') && !el.classList.contains('card--all')) return false
    el.click()
    return true
  }
  // Native remotes report Back outside the page's own key events.
  ;(window as unknown as { coaxAction?: (action: Action) => boolean }).coaxAction = (action) => {
    setModality('keys')
    const asked = sleep() === 'asking'
    touch()
    return asked || (editing() && stopEditing(action)) || dispatch(action)
  }

  const carryOn = () => (platform.tv ? 'Press any button' : pip() ? 'Point at this window' : 'Press a key or move the mouse')
  const Messages = () => (
    <Show when={sleep()} fallback={<Show when={toast()}><div class="toast" role="status">{toast()}</div></Show>}>
      <div class="toast" role="status">
        {sleep() === 'stopped' ? 'The sleep timer stopped playing.' : `Still watching? Coax stops in a minute. ${carryOn()} to carry on.`}
      </div>
    </Show>
  )

  return (
    <>
      <div id="backdrop" />
      <Show when={!intro()} fallback={<Intro onDone={() => setIntro(false)} />}>
        <Show when={!setup()} fallback={<Welcome onDone={() => setSetup(false)} />}>
          <div class="shell" aria-hidden={theatre()}>
            <Header />
            <main class={`view view--${view()}`}>
              <Switch>
                <Match when={view() === 'home'}><Home /></Match>
                <Match when={view() === 'guide'}><Guide /></Match>
                <Match when={view() === 'channels'}><Channels /></Match>
                <Match when={view() === 'saved'}><Saved /></Match>
                <Match when={view() === 'search'}><Search /></Match>
                <Match when={view() === 'settings'}><Settings /></Match>
              </Switch>
            </main>
          </div>
          <Show when={playing()}>
            <Show when={!pip()} fallback={<Pip><Messages /></Pip>}><Show when={theatre()} fallback={<Dock />}><Theatre /></Show></Show>
          </Show>
          <Show when={picking()}><Picker /></Show>
          <Show when={details()} keyed>{(d) => <Sheet details={d} />}</Show>
        </Show>
      </Show>
      <Show when={leaving()}>
        <div class="veil">
          <div class="ask" data-scope ref={(el) => queueMicrotask(() => focusFirst(el))}>
            <h2>Close Coax?</h2>
            <div class="buttons" data-nav="row">
              <button type="button" class="btn btn--primary" data-f data-default onClick={() => platform.exit()}><span>Close</span></button>
              <button type="button" class="btn btn--plain" data-f onClick={() => { setLeaving(false); focusFirst() }}><span>Stay</span></button>
            </div>
          </div>
        </div>
      </Show>
      <Show when={pinAsk()} keyed>{(ask) => <PinPrompt task={ask.task} done={ask.done} />}</Show>
      <Show when={pairCode()}>{(code) => <PairPrompt code={code()} />}</Show>
      <Show when={!pip()}><Messages /></Show>
    </>
  )
}

export const Starting = (props: { error?: string }) => (
  <div class="centre centre--full">
    <Show when={!props.error} fallback={<div class="ask"><h2>Coax couldn’t start</h2><p>{props.error}</p></div>}><Loop /></Show>
  </div>
)
