// The desktop window has no system frame; this is its bar, in Coax's own look.

import { getCurrentWindow } from '@tauri-apps/api/window'
import { createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { Mark } from '../components/brand'
import { playing } from '../store'
import { focusClicked, mac } from './mac'

const win = getCurrentWindow()
const [maximized, setMaximized] = createSignal(false)

const Glyph = (props: { d: string }) => <svg viewBox="0 0 10 10" aria-hidden="true"><path d={props.d} fill="none" stroke="currentColor" /></svg>

const Bar = () => (
  // Buttons never take the focus, so the arrow keys stay where they were.
  <div class="titlebar" classList={{ 'titlebar--mac': mac }} onMouseDown={(e) => { if ((e.target as HTMLElement).closest('button')) e.preventDefault() }}>
    <div class="titlebar__grip" data-tauri-drag-region>
      <Mark /><span>Coax</span>
      <Show when={playing()}>{(c) => <span class="titlebar__now">{c().title}</span>}</Show>
    </div>
    <Show when={!mac}>
    <button type="button" tabindex="-1" aria-label="Minimise" onClick={() => void win.minimize()}><Glyph d="M0 5.5h10" /></button>
    <button type="button" tabindex="-1" aria-label={maximized() ? 'Restore' : 'Maximise'} onClick={() => void win.toggleMaximize()}>
      <Glyph d={maximized() ? 'M.5 2.500h7v7h-7zM2.500 2.500v-2h7v7h-2' : 'M.5 .500h9v9h-9z'} />
    </button>
    <button type="button" tabindex="-1" class="titlebar__close" aria-label="Close" onClick={() => void win.close()}><Glyph d="M0 0l10 10M10 0L0 10" /></button>
    </Show>
  </div>
)

export function frame() {
  const root = document.documentElement
  root.classList.add('framed')
  if (mac) focusClicked()
  render(() => <Bar />, document.getElementById('bar')!)
  const update = async () => {
    const [full, max] = await Promise.all([win.isFullscreen(), win.isMaximized()])
    setMaximized(max)
    if (root.classList.contains('is-full') === full) return
    root.classList.toggle('is-full', full)
    // The space for the page changed after the window did.
    window.dispatchEvent(new Event('resize'))
  }
  void win.onResized(() => void update())
  void update()
}
