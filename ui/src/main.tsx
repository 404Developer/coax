import './polyfills'
import '@fontsource-variable/outfit/wght.css'
import './styles/app.css'
import { render } from 'solid-js/web'
import { App, Starting } from './app'
import { loadPlatform } from './platform'
import { start } from './store'

/** Everything is sized in rem: 192 across a 1080p screen, scaled to fit. */
function scale() {
  // On the desktop the title bar takes some of the window.
  const unit = Math.min(root.clientWidth / 192, root.clientHeight / 108)
  // Small windows scroll sooner than they become unreadable; TVs always fit.
  const least = __PLATFORM__ === 'desktop' || __PLATFORM__ === 'web' ? 5.5 : 0
  document.documentElement.style.fontSize = `${Math.max(least, unit).toFixed(3)}px`
}
const root = document.getElementById('app')!
if (__PLATFORM__ === 'desktop') void import('./platform/titlebar').then(({ frame }) => { frame(); scale() })
scale()
window.addEventListener('resize', scale)
document.body.classList.add(`on-${__PLATFORM__}`)
// Native video sits behind the page there; #backdrop is the only opaque layer.
if (__PLATFORM__ === 'android') document.documentElement.classList.add('native')
window.addEventListener('contextmenu', (e) => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault() })

const splash = document.getElementById('splash')
let stop = render(() => <Starting />, root)

loadPlatform()
  .then(start)
  .then(() => { stop(); render(() => <App />, root) })
  .catch((error: unknown) => {
    stop()
    stop = render(() => <Starting error={error instanceof Error ? error.message : String(error)} />, root)
  })
  .finally(() => splash?.remove())
