import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { listed } from '../format'
import { focused, focusFirst, move, resume } from '../nav/focus'
import { onAction } from '../nav/keys'
import { allowed, call, forgetPin, guardedSources, platform, reload, shutAway, type PinTask } from '../store'
import { Button, Icon } from './brand'

const DIGITS = 4
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'erase', '0']
type Step = 'old' | 'new' | 'again' | 'forgotten'

const TITLES: Record<Step, string> = { old: 'Type your PIN', new: 'Choose a PIN', again: 'Type it once more', forgotten: 'Forgotten your PIN?' }

/** Digits to press with a remote. */
export const Keypad = (props: { onKey: (key: string) => void }) => (
  <div class="pin__keys">
    <For each={KEYS}>
      {(key) => (
        <button type="button" class="btn" data-f data-default={key === '5' ? '' : undefined} aria-label={key === 'erase' ? 'Erase' : key} onClick={() => props.onKey(key)}>
          {key === 'erase' ? <Icon name="back" /> : key}
        </button>
      )}
    </For>
  </div>
)

const random = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => (b < 16 ? '0' : '') + b.toString(16)).join('')

/** Asks for the PIN, or for a new one. Works with number keys, arrows and a mouse alike. */
export const PinPrompt = (props: { task: PinTask; done: (ok: boolean) => void }) => {
  let root!: HTMLDivElement
  const [step, setStep] = createSignal<Step>(props.task === 'new' ? 'new' : 'old')
  const [typed, setTyped] = createSignal('')
  const [error, setError] = createSignal('')
  const [wait, setWait] = createSignal(0)
  const [busy, setBusy] = createSignal(false)
  let old = ''
  let first = ''
  const before = document.activeElement as HTMLElement | null
  onMount(() => focusFirst(root))
  onCleanup(() => (before?.isConnected ? before.focus({ preventScroll: true }) : queueMicrotask(resume)))
  const tick = setInterval(() => setWait((n) => Math.max(0, n - 1)), 1000)
  onCleanup(() => clearInterval(tick))

  const finish = async () => {
    await reload()
    props.done(true)
  }
  /** Whether the core took the PIN. Says so when it didn't. */
  const accepted = async (method: string, params: object) => {
    const { ok, wait } = await call<{ ok: boolean; wait: number }>(method, params)
    setWait(wait)
    if (!ok) setError(wait ? '' : 'That isn’t the PIN.')
    return ok
  }
  const submit = async (pin: string) => {
    if (step() === 'new') {
      first = pin
      return void setStep('again')
    }
    if (step() === 'again') {
      if (pin === first) return void ((await accepted('lock.pin', { pin, old: old || undefined, random: random() })) && (await finish()))
      setError('Those two weren’t the same. Choose your PIN again.')
      return void setStep('new')
    }
    if (!(await accepted(props.task === 'off' ? 'lock.off' : 'lock.open', { pin }))) return
    if (props.task !== 'change') return finish()
    old = pin
    setStep('new')
  }
  const type = (key: string) => {
    if (busy() || wait() || step() === 'forgotten') return
    setError('')
    if (key === 'erase') return void setTyped(typed().slice(0, -1))
    setTyped(typed() + key)
    if (typed().length < DIGITS) return
    setBusy(true)
    // Long enough to see the last dot fill.
    setTimeout(() => void submit(typed())
      .catch((problem) => setError(typeof problem === 'string' ? problem : (problem as Error).message))
      .finally(() => { setTyped(''); setBusy(false) }), 120)
  }
  const show = (next: Step) => {
    setTyped('')
    setError('')
    setStep(next)
    queueMicrotask(() => focusFirst(root))
  }
  onCleanup(onAction((action, repeat) => {
    if (action.startsWith('digit')) { if (!repeat) type(action.slice(5)) }
    else if (action === 'back') {
      if (step() === 'forgotten') show('old')
      else if (typed() && !busy()) type('erase')
      else if (!busy()) props.done(false)
    }
    else if (action === 'up' || action === 'down' || action === 'left' || action === 'right') move(action)
    else if (action === 'ok' && !repeat) focused()?.click()
    // Everything else would act on what is behind.
    return true
  }, 200))

  const names = () => listed(guardedSources().map((s) => s.name))
  const only = () => guardedSources().length === 1
  return (
    <div class="veil veil--top">
      <div class="ask pin" data-scope role="dialog" aria-label={TITLES[step()]} ref={root}>
        <h2>{TITLES[step()]}</h2>
        <Show when={step() !== 'forgotten'} fallback={
          <>
            <p class="quiet">{names()
              ? `Coax can’t show it to you. It can remove the PIN, but every source with something locked in it goes too: ${names()}. You can add ${only() ? 'it' : 'them'} again afterwards.`
              : 'Nothing is locked, so only the PIN goes.'}</p>
            <div class="buttons" data-nav="row">
              <Button label="Go back" default onPress={() => show('old')} />
              <Button label={names() ? `Remove the ${only() ? 'source' : 'sources'} and the PIN` : 'Remove the PIN'} onPress={() => void forgetPin().then(() => props.done(false))} />
            </div>
          </>
        }>
          <p class="pin__note" classList={{ 'is-wrong': !!error() || wait() > 0 }} role="status">
            {wait() ? `Too many wrong PINs. Try again in ${wait()} ${wait() === 1 ? 'second' : 'seconds'}.` : error() || (step() === 'new' ? `4 digits, for this ${platform.tv ? 'TV' : 'computer'} only.` : '')}
          </p>
          <p class="pin__dots" aria-label={`${typed().length} of ${DIGITS} digits typed`}><For each={Array.from({ length: DIGITS }, (_, i) => i)}>{(i) => <i classList={{ 'is-on': i < typed().length }} />}</For></p>
          <Keypad onKey={type} />
          <div class="buttons" data-nav="row">
            <Button label="Cancel" onPress={() => props.done(false)} />
            <Show when={step() === 'old'}><Button label="Forgotten it?" onPress={() => show('forgotten')} /></Show>
          </div>
        </Show>
      </div>
    </div>
  )
}

/** In place of a page that is empty because all of it is locked. */
export const Locked = () => <Show when={shutAway()}><p>Everything here is locked.</p><div class="buttons"><Button label="Type the PIN" icon="lock" onPress={() => void allowed()} /></div></Show>
