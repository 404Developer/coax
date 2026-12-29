import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import { Button, Loop, Wordmark } from '../components/brand'
import { count } from '../format'
import { focusFirst } from '../nav/focus'
import { onAction } from '../nav/keys'
import { go, platform, refresh, work } from '../store'
import { SourceForm } from './source-form'

/** The brand film. Any key or click skips it. */
export const Intro = (props: { onDone: () => void }) => {
  let done = false
  const finish = () => { if (!done) { done = true; props.onDone() } }
  const guard = setTimeout(finish, 7000)
  onCleanup(() => clearTimeout(guard))
  onCleanup(onAction(() => { finish(); return true }, 100))
  return (
    <div class="intro" onClick={finish}>
      <video src="./brand/cable-intro.mp4" autoplay playsinline onEnded={finish} onError={finish} ref={(el) => { el.volume = 0.5; queueMicrotask(() => el.play().catch(() => { el.muted = true; void el.play().catch(finish) })) }} />
    </div>
  )
}

/** First run: one form, then watch the import happen. */
export const Welcome = (props: { onDone: () => void }) => {
  let root!: HTMLDivElement
  const [id, setId] = createSignal<string | null>(null)
  const [error, setError] = createSignal('')
  onMount(() => focusFirst(root))
  const progress = () => (id() ? work[id()!] : null)
  const load = async (source: string) => {
    setId(source)
    setError('')
    try {
      await refresh(source)
      props.onDone()
      go('home')
    } catch (problem) {
      setError(typeof problem === 'string' ? problem : (problem as Error).message)
      queueMicrotask(() => focusFirst(root))
    }
  }
  return (
    <div class="welcome" data-scope ref={root}>
      <div class="welcome__side">
        <Wordmark class="welcome__wordmark" />
        <h1>Bring your own channels.</h1>
        <p>Coax turns the playlist and guide you already have into live TV that’s easy to browse. Add as many sources as you like.</p>
      </div>
      <div class="welcome__main" data-scroll="y">
        <Show when={id()} fallback={<SourceForm brief onSaved={(saved) => void load(saved)} />}>
          <div class="welcome__work">
            <Show when={!error()} fallback={
              <>
                <h2>That didn’t load</h2>
                <p>{error()}</p>
                <div class="buttons" data-nav="row">
                  <Button label="Try again" kind="primary" default onPress={() => void load(id()!)} />
                  <Button label="Open settings" onPress={() => { props.onDone(); go('settings') }} />
                </div>
              </>
            }>
              <Show when={!platform.tv} fallback={<Loop class="welcome__loop" />}><video class="welcome__film" src="./brand/loading-loop.mp4" autoplay loop muted playsinline /></Show>
              <h2>{progress()?.stage === 'guide' ? 'Loading the guide' : 'Loading channels'}</h2>
              <p class="quiet">{progress()?.count ? `${count(progress()!.count)} ${progress()!.stage === 'guide' ? 'programmes' : 'channels'} so far` : 'Contacting the source'}</p>
              <Show when={progress()?.stage === 'guide'}><Button label="Start watching" kind="primary" default onPress={() => { props.onDone(); go('home') }} /></Show>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}
