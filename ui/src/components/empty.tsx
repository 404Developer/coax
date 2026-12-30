import { Show } from 'solid-js'
import { allOff, go, state } from '../store'
import { Button } from './brand'
import { Locked } from './pin'

/** In place of a page with nothing on it, when there is a reason the viewer can undo. */
export const WhyEmpty = () => (
  <Show when={allOff()} fallback={<Locked />}>
    <p>{state.providers.length === 1 ? `${state.providers[0].name} is turned off.` : 'All your sources are turned off.'}</p>
    <div class="buttons"><Button label="Open Sources" onPress={() => go('settings')} /></div>
  </Show>
)
