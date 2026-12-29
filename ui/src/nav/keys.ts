// One vocabulary for keyboards, Android remotes and LG remotes.

export type Action =
  | 'up' | 'down' | 'left' | 'right' | 'ok' | 'back'
  | 'playpause' | 'play' | 'pause' | 'stop' | 'rewind' | 'forward'
  | 'chup' | 'chdown' | 'guide' | 'info' | 'search' | 'mute' | 'fullscreen' | 'volup' | 'voldown'
  | 'red' | 'green' | 'yellow' | 'blue'
  | `digit${number}`

const BY_KEY: Record<string, Action> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok', Escape: 'back', GoBack: 'back',
  BrowserBack: 'back', MediaPlayPause: 'playpause', MediaPlay: 'play', MediaPause: 'pause', MediaStop: 'stop',
  MediaRewind: 'rewind', MediaFastForward: 'forward', PageUp: 'chup', PageDown: 'chdown', ChannelUp: 'chup', ChannelDown: 'chdown',
  Guide: 'guide', Info: 'info', ColorF0Red: 'red', ColorF1Green: 'green', ColorF2Yellow: 'yellow', ColorF3Blue: 'blue',
}

/** Keys that only act as shortcuts while no text field is being edited. */
const SHORTCUTS: Record<string, Action> = {
  ' ': 'playpause', k: 'playpause', Backspace: 'back', f: 'fullscreen', F11: 'fullscreen', m: 'mute', g: 'guide',
  i: 'info', '/': 'search', '+': 'volup', '=': 'volup', '-': 'voldown', j: 'rewind', l: 'forward',
}

// webOS sends these without a usable `key`.
const BY_CODE: Record<number, Action> = {
  461: 'back', 403: 'red', 404: 'green', 405: 'yellow', 406: 'blue', 415: 'play', 19: 'pause', 413: 'stop',
  412: 'rewind', 417: 'forward', 33: 'chup', 34: 'chdown', 457: 'info', 458: 'guide',
}

export function actionOf(event: Pick<KeyboardEvent, 'key' | 'keyCode' | 'ctrlKey' | 'metaKey' | 'altKey'>, editing: boolean): Action | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null
  const direct = BY_KEY[event.key] ?? (event.key.length > 1 || event.key === '' ? BY_CODE[event.keyCode] : undefined)
  if (editing) return direct === 'left' || direct === 'right' ? null : direct ?? null
  if (direct) return direct
  if (/^[0-9]$/.test(event.key)) return `digit${Number(event.key)}`
  return SHORTCUTS[event.key] ?? SHORTCUTS[event.key.toLowerCase()] ?? null
}

type Handler = (action: Action, repeat: boolean, at: number) => boolean
const handlers: { handle: Handler; level: number }[] = []

/** Higher levels see keys first. Returns a function that removes the handler. */
export function onAction(handle: Handler, level = 0) {
  const entry = { handle, level }
  // Among equals, the newest (innermost) comes first.
  const at = handlers.findIndex((h) => h.level <= level)
  handlers.splice(at === -1 ? handlers.length : at, 0, entry)
  return () => void handlers.splice(handlers.indexOf(entry), 1)
}

export function dispatch(action: Action, repeat = false, at = 0) {
  return handlers.slice().some((h) => h.handle(action, repeat, at))
}

const LONG_MS = 600

/**
 * Tells a press from a hold by when the remote sent its keys. A timer would
 * call a quick press long whenever a slow TV is late to deliver the release.
 */
export function pressOrHold(press: () => void, hold: () => void) {
  let since: number | null = null
  return {
    down(at: number, repeat: boolean) {
      if (!repeat) since = at
      else if (since !== null && at - since >= LONG_MS) { since = null; hold() }
    },
    up(at: number) {
      if (since === null) return
      const long = at - since >= LONG_MS
      since = null
      if (long) hold()
      else press()
    },
    cancel() { since = null },
  }
}
