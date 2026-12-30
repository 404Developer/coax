import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js'
import { Portal } from 'solid-js/web'
import { Button, Icon, Loop } from '../components/brand'
import { TextField } from '../components/form'
import { Keypad } from '../components/pin'
import type { SourceState } from '../engine/types'
import { count, listed } from '../format'
import { focusFirst, resume } from '../nav/focus'
import { onAction } from '../nav/keys'
import type { Device, PairProblem, Waiting } from '../pair'
import { mac } from '../platform/mac'
import { answerCallers, platform, state, whileGiving } from '../store'

/** Long enough for a second device to answer before the only one is chosen. */
const ALONE_MS = 1200
const SLOW_MS = 15_000

/** For when nobody answers for a while. */
const Apart = () => (
  <p class="quiet">Nothing has answered yet. Check that Coax is up to date on the other device, and that both are on the same network. Guest networks and VPNs often keep devices apart.{mac ? ' On this Mac, Coax also has to be allowed in System Settings, Privacy & Security, Local Network.' : ''}</p>
)

const reason = (problem: unknown) => (typeof problem === 'string' ? problem : (problem as Error).message)

/** Asks which sources should go, before looking for a device. Those in use are ticked. */
export const SendChoice = (props: { onChosen: (sources: SourceState[]) => void; onClose: () => void }) => {
  let root!: HTMLDivElement
  const [chosen, setChosen] = createSignal(state.providers.filter((s) => s.enabled).map((s) => s.id))
  const has = (id: string) => chosen().includes(id)
  const before = document.activeElement as HTMLElement | null
  onMount(() => focusFirst(root))
  onCleanup(() => (before?.isConnected ? before.focus({ preventScroll: true }) : queueMicrotask(resume)))
  onCleanup(onAction((action) => {
    if (action !== 'back') return false
    props.onClose()
    return true
  }, 50))
  const about = (s: SourceState) => [
    state.adapters.find((a) => a.id === s.adapter)?.label, s.stats.channels && `${count(s.stats.channels)} channels`, !s.enabled && 'turned off here',
  ].filter(Boolean).join(', ')
  return (
    <Portal>
      <div class="veil" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
        <div class="ask choose" data-scope role="dialog" aria-label="Choose what to send" ref={root}>
          <h2>Which sources do you want to send?</h2>
          <div class="choose__list" data-scroll="y">
            <For each={state.providers}>
              {(s) => (
                <button type="button" class="tick" role="checkbox" aria-checked={has(s.id)} data-f onClick={() => setChosen((all) => (all.includes(s.id) ? all.filter((id) => id !== s.id) : [...all, s.id]))}>
                  <span class="tick__box" classList={{ 'is-on': has(s.id) }}><Icon name="check" /></span>
                  <span class="tick__text">{s.name}<small>{about(s)}</small></span>
                </button>
              )}
            </For>
          </div>
          <div class="buttons" data-nav="row">
            <Button label="Continue" kind="primary" default={chosen().length > 0} disabled={!chosen().length} onPress={() => props.onChosen(state.providers.filter((s) => has(s.id)))} />
            <Button label="Cancel" onPress={props.onClose} />
          </div>
        </div>
      </div>
    </Portal>
  )
}

/** On the device with the sources: finds others, then takes the code one of them shows. */
export const SendPanel = (props: { sources: { id: string; name: string }[]; onClose: () => void }) => {
  const finder = platform.finder!
  let root!: HTMLDivElement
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
      setSent(await finder.send(code(), props.sources.map((s) => s.id)))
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
  /** What was chosen but isn't there now. Two sources can have one name. */
  const missing = () => {
    const there = [...sent()]
    return props.sources.map((s) => s.name).filter((name) => {
      const at = there.indexOf(name)
      if (at >= 0) there.splice(at, 1)
      return at < 0
    })
  }
  const type = (text: string) => {
    setCode(text.replace(/\D/g, '').slice(0, 6))
    void submit()
  }
  /** On a TV there is no text field, and so no keyboard over half the screen. */
  const press = (key: string) => { if (!busy()) type(key === 'erase' ? code().slice(0, -1) : code() + key) }
  onCleanup(onAction((action, repeat) => {
    if (!platform.tv || step() !== 'code') return false
    if (action.startsWith('digit')) { if (!repeat) press(action.slice(5)) }
    else if (action === 'back' && code() && !busy()) press('erase')
    else return false
    return true
  }, 10))
  /** What there is to choose changes by itself, and a remote has to be somewhere. */
  const settle = () => { if (platform.tv) queueMicrotask(() => focusFirst(root)) }
  createEffect(on(step, settle, { defer: true }))
  const found = (next: Device) => {
    setDevices((all) => [...all, next])
    if (devices().length === 1 && step() === 'looking') settle()
    // Someone is waiting at that computer. A TV answers whenever Coax is on, so
    // it may not be the one that is meant. After a failure the viewer decides.
    const only = () => devices().length === 1 && step() === 'looking' && !error()
    if (next.computer && only()) alone = setTimeout(() => { if (only()) void ask(next) }, ALONE_MS)
  }

  // Android and LG close the connections of an app that is put aside.
  const aside = () => { if (document.hidden) props.onClose() }
  if (platform.tv) document.addEventListener('visibilitychange', aside)
  onCleanup(() => document.removeEventListener('visibilitychange', aside))
  whileGiving(true)
  onMount(() => void finder.search({
    found,
    ended: (id) => { if (id === device()?.id && step() === 'code' && !busy()) fail(`Sending was stopped on ${device()!.name}.`) },
    problem: fail,
  }).catch(fail))
  const patience = setTimeout(() => setSlow(true), SLOW_MS)
  onCleanup(() => { clearTimeout(alone); clearTimeout(patience); finder.stop(); whileGiving(false) })

  return (
    <div class="form" ref={root}>
      <h1 class="page__title">Send to a device</h1>
      <Show when={step() === 'looking' || step() === 'asking'}>
        <p class="quiet">This copies {listed(props.sources.map((s) => s.name))} to a TV or another computer, so you don’t have to type anything there. On a TV, open Coax. On a computer, open Settings, Sources and choose Get from a device.</p>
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
        <Show when={platform.tv} fallback={<div ref={field}><TextField label={`Code shown on ${device()?.name}`} value={code()} placeholder="123 456" autofocus onInput={type} /></div>}>
          <p>Type the code shown on {device()?.name}.</p>
          <p class="code__digits" aria-label={`${code().length} of 6 digits typed`}><For each={[0, 1, 2, 3, 4, 5]}>{(i) => <i>{code()[i]}</i>}</For></p>
          <div class="code__keys"><Keypad onKey={press} /></div>
        </Show>
        <Show when={error()}><p class="form__error" role="alert">{error()}</p></Show>
        <p class="quiet">{busy() ? `Sending ${listed(props.sources.map((s) => s.name))}` : 'The code protects your private links on the way.'}</p>
      </Show>
      <Show when={step() === 'done'}>
        <p>{listed(sent())} {sent().length === 1 ? 'is' : 'are'} on {device()?.name} now. It’s loading the channels.</p>
        <Show when={missing().length}><p class="form__error" role="alert">{listed(missing())} couldn’t be added there. Update Coax on {device()?.name}, then send again.</p></Show>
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
      <h1 class="page__title">Get from a device</h1>
      <p class="quiet">On the TV or computer that has your sources, open Settings, Sources and choose Send to a device.</p>
      <Show when={error()}><p class="form__error" role="alert">{error()}</p></Show>
      <Show when={waiting()}>{(now) => (
        <>
          <div class="finding"><Loop /><p>Waiting for the other device<small>It shows this one as {now().name}</small></p></div>
          <Show when={asked()}><p class="quiet">If Windows asks about Coax, choose Allow.</p></Show>
          <Show when={slow()}><Apart /></Show>
          <Show when={now().mustAsk}>
            <p class="quiet">Is the other device a Windows PC too? Then Windows has to let it find this one, and asks you once.</p>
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
