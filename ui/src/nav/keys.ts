// One vocabulary for keyboards, Android remotes and LG remotes.

export type Action =
  | 'up' | 'down' | 'left' | 'right' | 'ok' | 'back'
  | 'playpause' | 'play' | 'pause' | 'stop' | 'rewind' | 'forward'
  | 'chup' | 'chdown' | 'last' | 'guide' | 'info' | 'search' | 'mute' | 'fullscreen' | 'pip' | 'volup' | 'voldown'
  | 'red' | 'green' | 'yellow' | 'blue'
  | `digit${number}`

const BY_KEY: Record<string, Action> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok', Escape: 'back', GoBack: 'back',
  BrowserBack: 'back', MediaPlayPause: 'playpause', MediaPlay: 'play', MediaPause: 'pause', MediaStop: 'stop',
  MediaRewind: 'rewind', MediaFastForward: 'forward', PageUp: 'chup', PageDown: 'chdown', ChannelUp: 'chup', ChannelDown: 'chdown', MediaLast: 'last',
  Guide: 'guide', Info: 'info', ColorF0Red: 'red', ColorF1Green: 'green', ColorF2Yellow: 'yellow', ColorF3Blue: 'blue',
}

/** Keys that only act as shortcuts while no text field is being edited. */
const SHORTCUTS: Record<string, Action> = {
  ' ': 'playpause', k: 'playpause', Backspace: 'back', f: 'fullscreen', F11: 'fullscreen', p: 'pip', m: 'mute', g: 'guide',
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

/** A key that is down with no repeat for this long was released unseen. */
const LOST_MS = 1000

/**
 * Knows which keys are down. Android's WebView reports a held key as one new
 * press after another, never as a repeat, so `event.repeat` can't be trusted.
 */
export class HeldKeys {
  private seen = new Map<string, number>()

  /** Whether this key was already down. */
  down(key: string, at: number, flagged: boolean) {
    const before = this.seen.get(key)
    this.seen.set(key, at)
    return flagged || (before !== undefined && at - before < LOST_MS)
  }

  up(key: string) { this.seen.delete(key) }
  clear() { this.seen.clear() }
}

const repeats = new WeakSet<Event>()

/** Watches keys before anything on the page handles them. */
export function watchKeys(target: Window) {
  const held = new HeldKeys()
  const down = (e: KeyboardEvent) => { if (held.down(e.key, e.timeStamp, e.repeat)) repeats.add(e) }
  const up = (e: KeyboardEvent) => held.up(e.key)
  const clear = () => held.clear()
  target.addEventListener('keydown', down, true)
  target.addEventListener('keyup', up, true)
  target.addEventListener('blur', clear)
  return () => {
    target.removeEventListener('keydown', down, true)
    target.removeEventListener('keyup', up, true)
    target.removeEventListener('blur', clear)
  }
}

export const isRepeat = (event: KeyboardEvent) => event.repeat || repeats.has(event)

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
