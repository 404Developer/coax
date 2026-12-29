import '@fontsource-variable/outfit/wght.css'
import './styles/app.css'
import { render } from 'solid-js/web'
import { App, Starting } from './app'
import { loadPlatform } from './platform'
import { start } from './store'

/** Everything is sized in rem: 192 across a 1080p screen, scaled to fit. */
function scale() {
  const unit = Math.min(window.innerWidth / 192, window.innerHeight / 108)
  document.documentElement.style.fontSize = `${Math.max(5.5, unit).toFixed(3)}px`
}
scale()
window.addEventListener('resize', scale)
document.body.classList.add(`on-${__PLATFORM__}`)
window.addEventListener('contextmenu', (e) => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault() })

const root = document.getElementById('app')!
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
