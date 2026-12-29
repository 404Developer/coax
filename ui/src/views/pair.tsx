import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { Button, Icon, Loop } from '../components/brand'
import { TextField } from '../components/form'
import { listed } from '../format'
import type { Device, PairProblem, Waiting } from '../pair'
import { mac } from '../platform/mac'
import { answerCallers, platform, state } from '../store'

/** Long enough for a second device to answer before the only one is chosen. */
const ALONE_MS = 1200
const SLOW_MS = 15_000

/** For when nobody answers for a while. */
const Apart = () => (
  <p class="quiet">Nothing has answered yet. Check that Coax is up to date on the other device, and that both are on the same network. Guest networks and VPNs often keep devices apart.{mac ? ' On this Mac, Coax also has to be allowed in System Settings, Privacy & Security, Local Network.' : ''}</p>
)

const reason = (problem: unknown) => (typeof problem === 'string' ? problem : (problem as Error).message)

/** On the computer with the sources: finds devices, then takes the code one of them shows. */
export const SendPanel = (props: { onClose: () => void }) => {
  const finder = platform.finder!
  const [step, setStep] = createSignal<'looking' | 'asking' | 'code' | 'done'>('looking')
  const [devices, setDevices] = createSignal<Device[]>([])
  const [device, setDevice] = createSignal<Device>()
  const [code, setCode] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [sent, setSent] = createSignal<string[]>([])
  const [slow, setSlow] = createSignal(false)
  let field: HTMLDivElement | undefined
  let alone: ReturnType<typeof setTimeout> | undefined

  const fail = (problem: unknown) => {
    setError(reason(problem))
    setStep('looking')
  }
  const ask = async (chosen: Device) => {
    clearTimeout(alone)
    setDevice(chosen)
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
  const found = (next: Device) => {
    setDevices((all) => [...all, next])
    // Someone is waiting at that computer. A TV answers whenever Coax is on, so
    // it may not be the one that is meant. After a failure the viewer decides.
    const only = () => devices().length === 1 && step() === 'looking' && !error()
    if (next.computer && only()) alone = setTimeout(() => { if (only()) void ask(next) }, ALONE_MS)
  }

  onMount(() => void finder.search({
    found,
    ended: (id) => { if (id === device()?.id && step() === 'code' && !busy()) fail(`Sending was stopped on ${device()!.name}.`) },
    problem: fail,
  }).catch(fail))
  const patience = setTimeout(() => setSlow(true), SLOW_MS)
  onCleanup(() => { clearTimeout(alone); clearTimeout(patience); finder.stop() })

  return (
    <div class="form">
      <h1 class="page__title">Send to a device</h1>
      <Show when={step() === 'looking' || step() === 'asking'}>
        <p class="quiet">This copies your sources to a TV or another computer, so you don’t have to type them there. On a TV, open Coax. On a computer, open Settings, Sources and choose Get from a computer.</p>
        <Show when={error()}><p class="form__error" role="alert">{error()}</p></Show>
        <Show when={step() === 'looking' && devices().length} fallback={
          <div class="finding"><Loop /><p>{step() === 'asking' ? `Connecting to ${device()?.name}` : 'Looking for devices on your network'}</p></div>
        }>
          <div>
            <For each={devices()}>{(d) => <button type="button" class="line" data-f onClick={() => void ask(d)}><Icon name={d.computer ? 'computer' : 'tv'} class="line__icon" /><span class="line__title">{d.name}</span><span class="line__more">{d.address}</span></button>}</For>
          </div>
        </Show>
        <Show when={slow() && !devices().length && !error()}><Apart /></Show>
      </Show>
      <Show when={step() === 'code'}>
        <div ref={field}><TextField label={`Code shown on ${device()?.name}`} value={code()} placeholder="123 456" autofocus onInput={type} /></div>
        <Show when={error()}><p class="form__error" role="alert">{error()}</p></Show>
        <p class="quiet">{busy() ? 'Sending your sources' : 'The code protects your private links on the way.'}</p>
      </Show>
      <Show when={step() === 'done'}>
        <p>{listed(sent())} {sent().length === 1 ? 'is' : 'are'} on {device()?.name} now. It’s loading the channels.</p>
        <p class="quiet">Changes you make here later aren’t sent by themselves. Send again to update {device()?.name}.</p>
        <Show when={state.lock.on.length}><p class="quiet">Your PIN and locks weren’t sent. To lock anything on {device()?.name}, choose a PIN there too.</p></Show>
      </Show>
      <div class="buttons" data-nav="row"><Button label={step() === 'done' ? 'Done' : 'Cancel'} kind={step() === 'done' ? 'primary' : 'plain'} onPress={props.onClose} /></div>
    </div>
  )
}

/** On the computer that wants sources. The code itself appears over everything, as on a TV. */
export const ReceivePanel = (props: { onClose: () => void }) => {
  const receiver = platform.receiver!
  const [waiting, setWaiting] = createSignal<Waiting>()
  const [asked, setAsked] = createSignal(false)
  const [slow, setSlow] = createSignal(false)
  const [error, setError] = createSignal('')
  const desk = answerCallers(receiver)
  const begin = (ask: boolean) => {
    setError('')
    receiver.begin(ask, setError).then((now) => { setWaiting(now); setAsked(ask) }, (problem) => setError(reason(problem)))
  }
  onMount(() => begin(false))
  const patience = setTimeout(() => setSlow(true), 3 * SLOW_MS)
  onCleanup(() => { clearTimeout(patience); desk.stop() })
  return (
    <div class="form">
      <h1 class="page__title">Get from a computer</h1>
      <p class="quiet">On the computer that has your sources, open Settings, Sources and choose Send to a device.</p>
      <Show when={error()}><p class="form__error" role="alert">{error()}</p></Show>
      <Show when={waiting()}>{(now) => (
        <>
          <div class="finding"><Loop /><p>Waiting for the other computer<small>It shows this one as {now().name}</small></p></div>
          <Show when={asked()}><p class="quiet">If Windows asks about Coax, choose Allow.</p></Show>
          <Show when={slow()}><Apart /></Show>
          <Show when={now().mustAsk}>
            <p class="quiet">Is the other computer a Windows PC too? Then Windows has to let it find this one, and asks you once.</p>
          </Show>
        </>
      )}</Show>
      <div class="buttons" data-nav="row">
        <Button label="Cancel" onPress={props.onClose} />
        <Show when={waiting()?.mustAsk}><Button label="Let Windows PCs find this one" onPress={() => begin(true)} /></Show>
      </div>
    </div>
  )
}
