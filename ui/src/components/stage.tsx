import { Show } from 'solid-js'
import type { Channel } from '../engine/types'
import { preview, state } from '../store'

/** Says why the focused channel isn't moving, when that would otherwise be a puzzle. */
export const PreviewNote = (props: { channel?: Channel | null }) => {
  const text = () => {
    if (!props.channel || preview.channel !== props.channel.id || !preview.refusal) return ''
    const source = state.providers.find((p) => p.id === props.channel!.provider)
    switch (preview.refusal) {
      case 'busy': return source && source.maxConnections > 0 ? 'No preview: this source has no free connection' : ''
      case 'paused': return 'Previews paused: the source is in use elsewhere'
      case 'device': return 'No preview while another channel is playing'
      case 'failed': return 'No preview available'
      default: return ''
    }
  }
  return <Show when={text()}><span class="note">{text()}</span></Show>
}
