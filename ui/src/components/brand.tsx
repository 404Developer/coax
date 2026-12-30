import { For, type JSX } from 'solid-js'

export const Mark = (props: { class?: string }) => <img class={props.class} src="./brand/coax-mark-on-dark.svg" alt="" draggable={false} />
export const Wordmark = (props: { class?: string }) => <img class={props.class} src="./brand/coax-wordmark-on-dark.svg" alt="Coax" draggable={false} />

/** The brand's loading loop, drawn so it stays sharp at any size and leaves video decoders free. */
export const Loop = (props: { class?: string; label?: string }) => (
  <svg class={`loop ${props.class ?? ''}`} viewBox="0 0 100 100" role="img" aria-label={props.label ?? 'Loading'}>
    <circle class="loop__ring" cx="50" cy="50" r="42.8" pathLength="100" />
    <g class="loop__core">
      <circle cx="50" cy="50" r="28" fill="#E07B39" />
      <path d="M41.5 38.6c0-2.6 2.6-4 4.8-2.7l17.1 10.2c2.8 1.7 2.8 6 0 7.7L46.300 64c-2.2 1.300-4.800-.1-4.800-2.700z" fill="#14120F" />
    </g>
  </svg>
)

const PATHS = {
  play: 'M8 5.600c0-1.300 1.400-2.100 2.500-1.400l9 5.900c1.100.7 1.100 2.300 0 3l-9 5.900c-1.100.7-2.500-.1-2.500-1.400z',
  pause: 'M7 5h3.500v14H7zM13.500 5H17v14h-3.500z',
  back10: 'M12 5V2L7.500 6 12 10V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z',
  last: 'M7 11 3 15l4 4v-3h7v-2H7zm14-2-4-4v3h-7v2h7v3z',
  live: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM5.600 5.600 7 7a7 7 0 0 0 0 10l-1.400 1.400a9 9 0 0 1 0-12.800zm12.800 0a9 9 0 0 1 0 12.800L17 17a7 7 0 0 0 0-10z',
  cc: 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-4 4v-4H4a2 2 0 0 1-2-2V6c0-1.100.9-2 2-2zm3 6h6V8H7zm8 0h2V8h-2zm-8 4h2v-2H7zm4 0h6v-2h-6z',
  audio: 'M12 3v11.300A3.500 3.500 0 1 0 14 17.500V7h4V3z',
  volume: 'M3 9v6h4l5 4.500v-15L7 9zm11.500-.9a5 5 0 0 1 0 7.800l1.200 1.600a7 7 0 0 0 0-11zM17 4.900a9 9 0 0 1 0 14.200l1.200 1.500a11 11 0 0 0 0-17.200z',
  muted: 'M3 9v6h4l5 4.500v-15L7 9zm18.500 .9-1.400-1.400-2.600 2.600-2.600-2.600-1.400 1.400 2.600 2.600-2.600 2.600 1.400 1.400 2.600-2.600 2.600 2.600 1.400-1.400-2.600-2.600z',
  pip: 'M4 4h16a2 2 0 0 1 2 2v5h-2V6H4v12h6v2H4a2 2 0 0 1-2-2V6c0-1.100.9-2 2-2zm9 9h8a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z',
  mini: 'M4 5h16v2H4zm0 4.500h16v2H4zM4 14h6v2H4zm8.500 0H20v5.500h-7.500z',
  previous: 'M6 5h2.500v14H6zm13 .5v13L9.500 12z',
  next: 'M15.500 5H18v14h-2.500zM5 5.500v13l9.500-6.500z',
  heart: 'M12 20.700 4.300 13a5.200 5.200 0 0 1 7.400-7.300l.3.300.3-.3a5.200 5.200 0 0 1 7.400 7.300z',
  guide: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6c0-1.100.9-2 2-2zm0 5v3h5V9zm7 0v3h7V9zm-7 5v3h9v-3zm11 0v3h3v-3z',
  search: 'M10.500 3a7.500 7.500 0 0 1 5.900 12.100l4.300 4.200-1.400 1.400-4.300-4.300A7.500 7.500 0 1 1 10.500 3zm0 2a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11z',
  settings: 'M10.300 2h3.400l.5 2.600 1.800 1 2.500-.9 1.700 3-2 1.700v2.100l2 1.700-1.700 3-2.500-.9-1.800 1-.5 2.700h-3.400l-.5-2.700-1.800-1-2.500.9-1.700-3 2-1.700V9.400l-2-1.700 1.700-3 2.500.9 1.800-1zM12 7.500a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  full: 'M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z',
  close: 'm6.400 5 5.600 5.600L17.600 5 19 6.400 13.400 12l5.600 5.600-1.400 1.400-5.600-5.600L6.400 19 5 17.600l5.600-5.600L5 6.400z',
  back: 'M20 11H7.8l5.600-5.600L12 4l-8 8 8 8 1.400-1.400L7.800 13H20z',
  tv: 'M4 5h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7c0-1.100.9-2 2-2zm0 2v9h16V7zm4 12h8v2H8z',
  computer: 'M5 4h14a2 2 0 0 1 2 2v9H3V6c0-1.100.9-2 2-2zm0 2v7h14V6zM1 17h22v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  multi: 'M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z',
  enlarge: 'M3 4h18v16H3zm2 2v12h14V6zm2 2h10v8H7z',
  lock: 'M12 2a5 5 0 0 1 5 5v3h1a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1V7a5 5 0 0 1 5-5zm0 2a3 3 0 0 0-3 3v3h6V7a3 3 0 0 0-3-3zm0 10a1.700 1.700 0 0 0-.9 3.200V19h1.800v-1.800A1.700 1.700 0 0 0 12 14z',
  unlock: 'M12 2a5 5 0 0 1 4.900 4h-2.100A3 3 0 0 0 9 7v3h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1V7a5 5 0 0 1 5-5zm0 12a1.700 1.700 0 0 0-.9 3.200V19h1.800v-1.800A1.700 1.700 0 0 0 12 14z',
  check: 'm9.500 16.200-4-4L4 13.700l5.500 5.500L20.300 8.400l-1.500-1.500z',
} as const
export type IconName = keyof typeof PATHS

export const Icon = (props: { name: IconName; class?: string }) => (
  <svg class={`icon ${props.class ?? ''}`} viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[props.name]} fill="currentColor" /></svg>
)

export const Button = (props: {
  label: string
  icon?: IconName
  kind?: 'primary' | 'plain' | 'round' | 'ring'
  default?: boolean
  disabled?: boolean
  active?: boolean
  /** For the mouse only: keys have their own way to do this. */
  mouse?: boolean
  onPress: () => void
}) => (
  <button
    type="button" class={`btn btn--${props.kind ?? 'plain'}`} classList={{ 'is-active': props.active }} data-f={props.mouse ? undefined : ''} tabindex={props.mouse ? -1 : undefined}
    data-default={props.default ? '' : undefined} disabled={props.disabled} aria-label={props.label} aria-pressed={props.active}
    title={props.kind === 'round' || props.kind === 'ring' ? props.label : undefined} onClick={() => props.onPress()}
  >
    {props.icon && <Icon name={props.icon} />}
    {props.kind !== 'round' && props.kind !== 'ring' && <span>{props.label}</span>}
  </button>
)

export const Tags = (props: { items: (string | undefined | false)[] }) => (
  <For each={props.items.filter(Boolean)}>{(tag) => <span class="tag">{tag as string}</span>}</For>
)

export const Meter = (props: { value: number; knob?: boolean; class?: string }): JSX.Element => (
  <div class={`meter ${props.class ?? ''}`}>
    <div class="meter__fill" style={{ width: `${props.value * 100}%` }} />
    {props.knob && <div class="meter__knob" style={{ left: `${props.value * 100}%` }} />}
  </div>
)
