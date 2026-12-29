/** The desktop app on a Mac, where the system draws the window's buttons. */
export const mac = __PLATFORM__ === 'desktop' && navigator.userAgent.includes('Macintosh')

/**
 * Safari's engine gives a clicked button no focus and takes it from whatever
 * had it, so the arrow keys would lose their place after every click.
 */
export function focusClicked() {
  window.addEventListener('mousedown', (event) => {
    const el = event.button === 0 && !event.defaultPrevented && (event.target as Element).closest<HTMLElement>('button, input[type=range]')
    if (!el) return
    if (el.tagName !== 'BUTTON') return void setTimeout(() => el.focus({ preventScroll: true }))
    event.preventDefault()
    el.focus({ preventScroll: true })
  })
}
