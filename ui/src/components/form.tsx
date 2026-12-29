import { For, onMount, Show } from 'solid-js'
import { focus } from '../nav/focus'
import { platform } from '../store'
import { Icon, type IconName } from './brand'

/**
 * On TVs, focusing an input opens the on-screen keyboard at once, so a remote
 * lands on a button first and OK starts editing.
 */
export const TextField = (props: {
  label: string
  value: string
  onInput: (value: string) => void
  placeholder?: string
  help?: string
  icon?: IconName
  type?: string
  autofocus?: boolean
  big?: boolean
  invalid?: boolean
}) => {
  let input!: HTMLInputElement
  let handle: HTMLButtonElement | undefined
  onMount(() => { if (props.autofocus) (platform.tv ? handle! : input).focus({ preventScroll: true }) })
  const masked = () => props.value.includes('••')
  return (
    <div class="field" classList={{ 'field--big': props.big, 'is-invalid': props.invalid }}>
      <Show when={!props.big}><span class="field__label">{props.label}</span></Show>
      <div class="field__box">
        <Show when={props.icon}><Icon name={props.icon!} /></Show>
        <input
          ref={input} type={props.type ?? 'text'} aria-label={props.label} value={props.value} placeholder={props.placeholder}
          autocomplete="off" autocapitalize="off" spellcheck={false} tabindex={platform.tv ? -1 : 0} data-f={platform.tv ? undefined : ''}
          onInput={(e) => props.onInput(e.currentTarget.value)}
          // Editing a hidden link means replacing it.
          onFocus={(e) => { if (masked()) e.currentTarget.select() }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); focus(handle ?? input) } }}
        />
        <Show when={platform.tv}>
          <button type="button" class="field__handle" ref={handle} data-f data-default={props.autofocus ? '' : undefined} aria-label={`Edit ${props.label}`} onClick={() => input.focus()} />
        </Show>
      </div>
      <Show when={props.help}><small>{props.help}</small></Show>
    </div>
  )
}

export function Choice<T extends string | number>(props: { label: string; help?: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return (
    <div class="field">
      <span class="field__label">{props.label}</span>
      <div class="choice" data-nav="row" role="radiogroup" aria-label={props.label}>
        <For each={props.options}>
          {([value, label]) => (
            <button type="button" role="radio" aria-checked={props.value === value} classList={{ 'is-active': props.value === value }} data-f onClick={() => props.onChange(value)}>{label}</button>
          )}
        </For>
      </div>
      <Show when={props.help}><small>{props.help}</small></Show>
    </div>
  )
}

export const Toggle = (props: { label: string; help?: string; value: boolean; onChange: (value: boolean) => void }) => (
  <button type="button" class="toggle" role="switch" aria-checked={props.value} data-f onClick={() => props.onChange(!props.value)}>
    <span class="toggle__text">{props.label}<Show when={props.help}><small>{props.help}</small></Show></span>
    <span class="toggle__track" classList={{ 'is-on': props.value }}><span /></span>
  </button>
)
