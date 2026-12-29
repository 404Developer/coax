import { createEffect, createSignal, Show } from 'solid-js'
import type { Channel, Programme } from '../engine/types'

/** Android's WebView refuses plain HTTP pictures, so the shell fetches them. */
const reachable = (src: string) => (__PLATFORM__ === 'android' && /^http:/i.test(src) ? `/__net__?u=${encodeURIComponent(src)}` : src)

/** Hosts that failed once are not asked again this session. */
const broken = new Set<string>()

function Picture(props: { src?: string; class: string; onReady?: (el: HTMLImageElement) => void; fallback: () => any }) {
  const [failed, setFailed] = createSignal(false)
  // A picture can fail after its row has gone, when `props` can't be read any more.
  let src = ''
  createEffect(() => { src = props.src ?? ''; setFailed(!src || broken.has(src)) })
  return (
    <Show when={props.src && !failed()} fallback={props.fallback()}>
      <img
        class={props.class} src={reachable(props.src!)} alt="" loading="lazy" decoding="async" draggable={false} referrerpolicy="no-referrer"
        onLoad={(e) => (e.currentTarget.naturalWidth < 8 ? setFailed(true) : e.currentTarget.classList.add('is-ready'))}
        onError={() => { broken.add(src); setFailed(true) }}
      />
    </Show>
  )
}

const initials = (name: string) => name.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '•'

/** A cropped cable end, turned per channel, stands in for missing artwork. */
function hash(text: string) {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return Math.abs(h)
}

export const Logo = (props: { channel: Channel; class?: string }) => (
  <div class={`logo ${props.class ?? ''}`}>
    <Picture src={props.channel.logo} class="logo__img" fallback={() => <span class="logo__text">{initials(props.channel.title)}</span>} />
  </div>
)

export const Art = (props: { channel: Channel; programme?: Programme; class?: string }) => {
  const seed = () => hash(props.channel.title)
  return (
    <div class={`art ${props.class ?? ''}`} style={{ '--x': `${15 + (seed() % 70)}%`, '--y': `${(seed() >> 3) % 100}%` }}>
      <Picture
        src={props.programme?.icon} class="art__img"
        fallback={() => <><div class="art__rings" /><Logo channel={props.channel} class="logo--art" /></>}
      />
    </div>
  )
}
