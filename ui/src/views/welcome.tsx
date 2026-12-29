import { createEffect, createSignal, on, onCleanup, onMount, Show } from 'solid-js'
import { Button, Loop, Wordmark } from '../components/brand'
import { count } from '../format'
import { focusFirst } from '../nav/focus'
import { onAction } from '../nav/keys'
import { arrival, go, platform, refresh, work } from '../store'
import { ReceivePanel } from './pair'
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
  let form!: HTMLDivElement
  const [id, setId] = createSignal<string | null>(null)
  const [error, setError] = createSignal('')
  const [getting, setGetting] = createSignal(false)
  const show = (receive: boolean) => {
    setGetting(receive)
    queueMicrotask(() => focusFirst(form))
  }
  onMount(() => focusFirst(form))
  // Back here would close Coax.
  onCleanup(onAction((action) => {
    if (action !== 'back' || !getting()) return false
    show(false)
    return true
  }, 4))
  const progress = () => (id() ? work[id()!] : null)
  let left = false
  onCleanup(() => { left = true })
  /** Home opens with the first source that works; the rest follow behind it. */
  const load = async (sources: string[]) => {
    setError('')
    let problem: unknown
    for (let i = 0; i < sources.length; i++) {
      setId(sources[i])
      try {
        await refresh(sources[i])
      } catch (error) {
        problem ??= error
        continue
      }
      for (const other of sources.slice(i + 1)) void refresh(other).catch(() => {})
      // Already watching: don't pull the viewer back to Home.
      if (left) return
      props.onDone()
      go('home')
      return
    }
    setId(sources[0])
    setError(typeof problem === 'string' ? problem : (problem as Error).message)
    queueMicrotask(() => focusFirst(root))
  }
  createEffect(on(arrival, (got) => { if (got) void load(got.sources.map((s) => s.id)) }))
  return (
    <div class="welcome" data-scope ref={root}>
      <div class="welcome__side">
        <Wordmark class="welcome__wordmark" />
        <h1>Bring your own channels.</h1>
        <p>Coax turns the playlist and guide you already have into live TV that’s easy to browse. Add as many sources as you like.</p>
        <Show when={platform.callers}>
          <p class="welcome__pair"><b>Coax on your computer too?</b> Skip the typing: open Settings there and choose Send to a device.</p>
        </Show>
        <Show when={platform.receiver && !getting() && !id()}>
          <p class="welcome__pair"><b>Coax on another computer?</b> Copy its sources instead of typing them.</p>
          <Button label="Get from a computer" icon="computer" onPress={() => show(true)} />
        </Show>
      </div>
      <div class="welcome__main" data-scroll="y" ref={form}>
        <Show when={id()} fallback={getting() ? <ReceivePanel onClose={() => show(false)} /> : <SourceForm brief onSaved={(saved) => void load([saved])} />}>
          <div class="welcome__work">
            <Show when={!error()} fallback={
              <>
                <h2>That didn’t load</h2>
                <p>{error()}</p>
                <div class="buttons" data-nav="row">
                  <Button label="Try again" kind="primary" default onPress={() => void load(arrival()?.sources.map((s) => s.id) ?? [id()!])} />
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
