import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { SmallWindow } from './index'

/** The desktop window made small and kept above the others; see apps/desktop/src/pip.rs. */
export function smallWindow(): SmallWindow {
  const root = document.documentElement
  let last: Promise<void> = Promise.resolve()
  // Quick presses take turns.
  const inTurn = (work: () => Promise<void>) => (last = last.catch(() => {}).then(work))
  /** Resolves once the page has the room it had, which is just after the window does. */
  const roomFor = (width: number) => new Promise<void>((done) => {
    const check = () => {
      if (innerWidth < width) return
      window.removeEventListener('resize', check)
      done()
    }
    window.addEventListener('resize', check)
    setTimeout(() => { window.removeEventListener('resize', check); done() }, 600)
    check()
  })
  return {
    enter: () => inTurn(async () => {
      if (root.classList.contains('is-pip')) return
      // The page behind keeps its size, so its lists stay where they were.
      const app = document.getElementById('app')!
      const { width, height } = app.getBoundingClientRect()
      app.style.width = `${width}px`
      app.style.height = `${height}px`
      root.classList.add('is-pip')
      await invoke('pip_enter')
    }),
    leave: (away) => inTurn(async () => {
      if (!root.classList.contains('is-pip')) return
      const app = document.getElementById('app')!
      try {
        await invoke('pip_leave', { away })
        await roomFor(Math.min(parseFloat(app.style.width), 900))
      } finally {
        // Whatever the window did, there must be a page to see in it.
        app.style.width = app.style.height = ''
        root.classList.remove('is-pip')
        window.dispatchEvent(new Event('resize'))
      }
    }),
    drag: () => void getCurrentWindow().startDragging(),
    onagain: (then) => void listen('again', then),
  }
}
