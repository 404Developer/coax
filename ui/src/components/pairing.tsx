import { onCleanup, onMount } from 'solid-js'
import { focusFirst, resume } from '../nav/focus'
import { onAction } from '../nav/keys'
import type { Code } from '../pair'
import { dismissPairing, dropPreview, platform } from '../store'
import { Button } from './brand'

/** The code to type on the device that has the sources. Appears over anything. */
export const PairPrompt = (props: { code: Code }) => {
  let root!: HTMLDivElement
  const before = document.activeElement as HTMLElement | null
  onMount(() => {
    // Native previews on Android would cover it.
    dropPreview()
    focusFirst(root)
  })
  onCleanup(() => (before?.isConnected ? before.focus({ preventScroll: true }) : queueMicrotask(resume)))
  onCleanup(onAction((action, repeat) => {
    if (action === 'back' || (action === 'ok' && !repeat)) dismissPairing()
    return true
  }, 200))
  return (
    <div class="veil veil--top">
      <div class="ask pair" data-scope role="dialog" aria-label="Pair with another device" ref={root}>
        <h2>Type this code on {props.code.computer}</h2>
        <p class="quiet">{props.code.wrong ? 'The last code didn’t match, so here is a new one.' : `Its sources will be copied to this ${platform.tv ? 'TV' : 'computer'}.`}</p>
        <p class="pair__code">{props.code.code.slice(0, 3)}<span />{props.code.code.slice(3)}</p>
        <div class="buttons"><Button label="Not now" onPress={dismissPairing} /></div>
      </div>
    </div>
  )
}
