import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { Button, Loop } from '../components/brand'
import { TextField } from '../components/form'
import { listed } from '../format'
import { PairProblem, type Tv } from '../pair'
import { platform } from '../store'

/** Long enough for a second TV to answer before the only one is chosen. */
const ALONE_MS = 1200
const SLOW_MS = 15_000

/** On the computer: finds TVs, then takes the code one of them shows. */
export const PairPanel = (props: { onClose: () => void }) => {
  const finder = platform.finder!
  const [step, setStep] = createSignal<'looking' | 'asking' | 'code' | 'done'>('looking')
  const [tvs, setTvs] = createSignal<Tv[]>([])
  const [tv, setTv] = createSignal<Tv>()
  const [code, setCode] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [sent, setSent] = createSignal<string[]>([])
  const [slow, setSlow] = createSignal(false)
  let field: HTMLDivElement | undefined
  let alone: ReturnType<typeof setTimeout> | undefined

  const fail = (problem: unknown) => {
    setError(typeof problem === 'string' ? problem : (problem as Error).message)
    setStep('looking')
  }
  const ask = async (chosen: Tv) => {
    clearTimeout(alone)
    setTv(chosen)
    setError('')
    setCode('')
    setStep('asking')
    try {
      await finder.connect(chosen.id)
      setStep('code')
    } catch (problem) {
      fail(problem)
    }
  }
  const submit = async () => {
    if (busy() || code().length < 6) return
    setBusy(true)
    setError('')
    try {
      setSent(await finder.send(code()))
      setStep('done')
      finder.stop()
    } catch (problem) {
      if (!(problem as PairProblem).wrong) return fail(problem)
      setError((problem as Error).message)
      setCode('')
      field?.querySelector('input')?.focus()
    } finally {
      setBusy(false)
    }
  }
  const type = (text: string) => {
    setCode(text.replace(/\D/g, '').slice(0, 6))
    void submit()
  }
  const found = (next: Tv) => {
    setTvs((all) => [...all, next])
    // One TV needs no choosing. After a failure the viewer decides.
    if (tvs().length === 1) alone = setTimeout(() => { if (tvs().length === 1 && step() === 'looking' && !error()) void ask(next) }, ALONE_MS)
  }

  onMount(() => void finder.search(found, (id) => { if (id === tv()?.id && step() === 'code' && !busy()) fail('Pairing was stopped on the TV.') }).catch(fail))
  const patience = setTimeout(() => setSlow(true), SLOW_MS)
  onCleanup(() => { clearTimeout(alone); clearTimeout(patience); finder.stop() })

  return (
    <div class="form">
      <h1 class="page__title">Pair a TV</h1>
      <Show when={step() === 'looking' || step() === 'asking'}>
        <p class="quiet">Open Coax on your TV. This copies your sources to it, so you don’t have to type them with the remote.</p>
        <Show when={error()}><p class="form__error" role="alert">{error()}</p></Show>
        <Show when={step() === 'looking' && tvs().length} fallback={
          <div class="finding"><Loop /><p>{step() === 'asking' ? `Connecting to ${tv()?.name}` : 'Looking for TVs on your network'}</p></div>
        }>
          <div>
            <For each={tvs()}>{(t) => <button type="button" class="line" data-f onClick={() => void ask(t)}><span class="line__title">{t.name}</span><span class="line__more">{t.address}</span></button>}</For>
          </div>
        </Show>
        <Show when={slow() && !tvs().length && !error()}>
          <p class="quiet">No TV has answered yet. Check that Coax is open and up to date on it, and that both are on the same network. Guest networks and VPNs often keep devices apart.</p>
        </Show>
      </Show>
      <Show when={step() === 'code'}>
        <div ref={field}><TextField label={`Code shown on ${tv()?.name}`} value={code()} placeholder="123 456" autofocus onInput={type} /></div>
        <Show when={error()}><p class="form__error" role="alert">{error()}</p></Show>
        <p class="quiet">{busy() ? 'Sending your sources' : 'The code protects your private links on the way to the TV.'}</p>
      </Show>
      <Show when={step() === 'done'}>
        <p>{listed(sent())} {sent().length === 1 ? 'is' : 'are'} on {tv()?.name} now. It’s loading the channels.</p>
        <p class="quiet">Changes you make here later aren’t sent by themselves. Pair again to update the TV.</p>
      </Show>
      <div class="buttons" data-nav="row"><Button label={step() === 'done' ? 'Done' : 'Cancel'} kind={step() === 'done' ? 'primary' : 'plain'} onPress={props.onClose} /></div>
    </div>
  )
}
