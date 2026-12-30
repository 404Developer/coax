import { batch, createSignal, onCleanup } from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import { now, type AppState, type Category, type Channel, type Prefs, type Progress, type Programme, type Source } from './engine/types'
import { follow, retrace, type Place } from './nav/trail'
import type { Platform } from './platform'
import { ConnectionLedger } from './playback/ledger'
import { PlaybackManager, type Layout, type MainState, type PreviewState, type TileState } from './playback/manager'
import { StreamFailure } from './engine/types'
import { listed } from './format'
import { latest } from './latest'
import { PairDesk, type Arrival, type CallerLine, type Code } from './pair'

export type ViewName = 'home' | 'guide' | 'channels' | 'search' | 'saved' | 'settings'
export interface Details { channel: Channel; programme?: Programme }

export let platform: Platform
export let player: PlaybackManager

const [state, setState] = createStore<AppState>({
  providers: [], adapters: [], favourites: [], recents: [], lock: { pin: false, open: false, on: [] },
  prefs: { previews: true, previewSound: true, previewDelayMs: 800, clock: 'auto', hiddenGroups: [], pinnedGroups: [], intro: false, volume: 1, updates: true, sleepAfterMin: 0, explainConversion: false, playbackInfo: false, matchRate: false },
})
const [main, setMain] = createStore<MainState>({} as MainState)
const [preview, setPreview] = createStore<PreviewState>({ channel: null, playing: false, refusal: null })
/** Every channel on screen, and which one is in front: that one is `main`. */
const [tiles, setTiles] = createStore<TileState[]>([])
const [known, setKnown] = createStore<Record<string, Channel>>({})
export { state, main, preview, tiles }
export const [front, setFront] = createSignal(0)
/** One of several channels fills the screen for now. */
export const [solo, setSolo] = createSignal(false)
/** The channels being chosen for multiview, while its picker is open. */
export const [picking, setPicking] = createSignal<Channel[] | null>(null)

/** Bumped whenever channels, guide data or visibility change. */
export const [revision, setRevision] = createSignal(0)
export const [clock, setClock] = createSignal(now())
export const [view, setView] = createSignal<ViewName>('home')
export const [viewArg, setViewArg] = createSignal<string | null>(null)
export const [theatre, setTheatre] = createSignal(false)
export const [playing, setPlaying] = createSignal<Channel | null>(null)
export const [details, setDetails] = createSignal<Details | null>(null)
export const [muted, setMuted] = createSignal(false)
export const [toast, setToast] = createSignal<string | null>(null)
/** A newer Coax, and how far its download has come. */
export const [update, setUpdate] = createSignal<{ version: string; part?: number; problem?: string } | null>(null)
export const [work, setWork] = createStore<Record<string, Progress | null>>({})
/** `keys` for remotes and keyboards, `pointer` for a mouse or Magic Remote. */
export const [modality, setModality] = createSignal<'keys' | 'pointer'>('keys')

export const call = <T,>(method: string, params?: object) => platform.engine.call<T>(method, params)

export async function start(loaded: Platform) {
  platform = loaded
  setModality(loaded.tv ? 'keys' : 'pointer')
  await loaded.engine.init()
  const classify = async (status: number, othersOpen: boolean, body = '') => {
    const { kind, message } = await call<{ kind: StreamFailure['kind']; message: string }>('failure', { status, othersOpen, body })
    return new StreamFailure(kind, message)
  }
  const backend = loaded.backend(classify)
  const ledger = new ConnectionLedger((id) => {
    const source = state.providers.find((p) => p.id === id)
    return {
      max: source?.maxConnections ?? 1,
      reserved: source?.reservedConnections ?? 0,
      previews: state.prefs.previews && (source?.previews ?? false),
    }
  }, backend.decoders, undefined, undefined, backend.together)
  player = new PlaybackManager(loaded.engine, backend, ledger)
  player.onchange = () => batch(() => {
    setMain(reconcile(player.main))
    setTiles(reconcile(player.tiles))
    setFront(player.frontId)
    setPreview(reconcile(player.preview))
  })
  player.onlimit = (id) => {
    const name = state.providers.find((p) => p.id === id)?.name ?? 'This source'
    say(`${name} is in use on another device. Previews are paused for a few minutes.`)
  }
  window.addEventListener('online', () => player.online())
  player.onchange()
  await reload()
  if (loaded.callers) {
    const own = answerCallers(loaded.callers)
    let giving = false
    const attend = () => (document.hidden || giving ? own.stop() : own.start())
    document.addEventListener('visibilitychange', attend)
    whileGiving = (on) => { giving = on; attend() }
  }
  setInterval(() => setClock(now()), 5000)
  setInterval(() => void refreshStale(), 60_000)
  // Channels and the guide come first.
  const look = () => { if (state.prefs.updates) void checkUpdates().catch(() => {}) }
  setTimeout(look, 60_000)
  setInterval(look, 24 * 60 * 60_000)
}

export const reload = latest(() => call<AppState>('state'), (next) => {
  batch(() => {
    setState(reconcile(next))
    setRevision((n) => n + 1)
  })
  platform.matchRate?.(next.prefs.matchRate)
  if (!player) return
  player.previewSound = next.prefs.previewSound
  player.sound(next.prefs.volume, muted())
})

export function say(message: string) {
  setToast(message)
  setTimeout(() => setToast((current) => (current === message ? null : current)), 6000)
}

// ---- updates ---------------------------------------------------------------

/** Resolves to whether there is a newer version. Says so, except to a viewer who asked or is watching: they have the dot. */
export async function checkUpdates(quiet = false) {
  const version = await platform.updates?.check() ?? null
  if (update()?.part !== undefined) return true
  if (version && !quiet && !theatre() && version !== update()?.version) say(`Coax ${version} is out. See Settings, About Coax.`)
  setUpdate(version ? { version } : null)
  return !!version
}

export async function installUpdate() {
  const { version, part } = update()!
  if (part !== undefined) return
  setUpdate({ version, part: 0 })
  try {
    await platform.updates!.install!((part) => setUpdate({ version, part }))
  } catch (error) {
    setUpdate({ version, problem: typeof error === 'string' ? error : (error as Error).message })
  }
}

// ---- sources ---------------------------------------------------------------

export async function refresh(id: string, what = { playlist: true, guide: true }) {
  if (work[id]) return
  setWork(id, { id, stage: what.playlist ? 'playlist' : what.guide ? 'guide' : 'account', count: 0, bytes: 0 })
  try {
    await platform.engine.refresh(id, what, (p) => {
      // The plan is checked beside the guide, which is what takes the time.
      if (p.stage !== 'account') setWork(id, p)
      // New channels and the plan's stream limit count at once.
      if (p.stage !== 'guide' && p.done) void reload()
    })
  } finally {
    setWork(id, null)
    await reload()
  }
}

/** Refreshes whatever is older than the source's own intervals. */
export async function refreshStale() {
  for (const source of state.providers) {
    if (!source.enabled || work[source.id]) continue
    const age = (at: number) => (now() - at) / 60
    // After a failure, wait before trying again rather than hammering the source.
    const due = (at: number, every: number, error: string | null, kind: string) => {
      if (!error) return age(at) >= every
      const key = `${source.id}/${kind}`
      if (now() - (tried.get(key) ?? 0) < 15 * 60) return false
      tried.set(key, now())
      return true
    }
    const what = {
      playlist: due(source.status.playlistAt, source.playlistRefreshMin, source.status.playlistError, 'playlist'),
      guide: due(source.status.epgAt, source.epgRefreshMin, source.status.epgError, 'guide'),
    }
    // A source without any guide link would otherwise look stale forever.
    if (what.guide && !source.status.epgError && !hasGuide(source)) what.guide = false
    // Every refresh asks about the plan too. This is for sources that refresh rarely.
    const plan = due(source.status.accountAt, 1440, null, 'account') && now() - (tried.get(`${source.id}/account`) ?? 0) >= 15 * 60
    if (plan) tried.set(`${source.id}/account`, now())
    if (what.playlist || what.guide || plan) await refresh(source.id, what).catch(() => {})
  }
}
const tried = new Map<string, number>()

function hasGuide(source: AppState['providers'][number]) {
  return source.epgUrls.length > 0 || source.adapter !== 'm3u' || (source.usePlaylistEpg && source.stats.hasPlaylistEpg)
}

export async function saveSource(source: Partial<Source>) {
  const result = await call<{ id: string; playlistChanged: boolean; guideChanged: boolean }>('source.save', { source })
  await reload()
  stopGone()
  return result
}

export async function setPrefs(change: Partial<Prefs>) {
  await call('prefs.set', change)
  await reload()
}

export async function toggleFavourite(channel: Channel) {
  const added = await call<boolean>('favourite', { id: channel.id })
  say(added ? `${channel.title} saved` : `${channel.title} removed from Saved`)
  const open = details()
  if (open?.channel.id === channel.id) setDetails({ ...open, channel: { ...open.channel, favourite: added } })
  if (playing()?.id === channel.id) setPlaying({ ...playing()!, favourite: added })
  await reload()
}

// ---- the PIN ---------------------------------------------------------------

export type PinTask = 'open' | 'new' | 'change' | 'off'
/** The PIN prompt on screen, and who waits for its answer. */
export const [pinAsk, setPinAsk] = createSignal<{ task: PinTask; done: (ok: boolean) => void } | null>(null)

/** What was opened in Settings closes again on leaving it. */
let closing = false

/** Resolves to whether the viewer went through with it. */
export function askPin(task: PinTask) {
  // Native previews on Android would cover it.
  dropPreview()
  pinAsk()?.done(false)
  return new Promise<boolean>((resolve) => setPinAsk({
    task,
    done: (ok) => {
      setPinAsk(null)
      closing ||= ok && view() === 'settings'
      resolve(ok)
    },
  }))
}

/** Something is locked, and the PIN hasn't been given. */
export const shutAway = () => state.lock.pin && !state.lock.open && state.lock.on.length > 0

/** There are sources, and none of them is on. */
export const allOff = () => state.providers.length > 0 && state.providers.every((p) => !p.enabled)

/** Sources that are locked, or have a locked category. */
export const guardedSources = () => state.providers.filter((p) => state.lock.on.some((id) => id.split('|')[0] === p.id))

/** Whether locked things may be used, asking for the PIN if need be. */
export const allowed = async () => !shutAway() || askPin('open')

export function leaveSettings() {
  if (closing) void lockUp()
  closing = false
}

export async function setLock(id: string, name: string, on: boolean) {
  if (!state.lock.open && !(await askPin(state.lock.pin ? 'open' : 'new'))) return
  closing = true
  await call('lock.put', { id, on })
  await reload()
  // The rest closes on leaving Settings, but whoever is in the room sees this now.
  if (on) stopPlaying((c) => c.provider === id || `${c.provider}|${c.group}` === id)
  say(on ? `${name} is locked. It closes when you leave Settings.` : `${name} is unlocked`)
}

/** Puts everything locked out of reach again, and stops what was playing of it. */
export async function lockUp() {
  if (!state.lock.open) return
  closing = false
  const on = document.hidden && platform.tv ? resting : onScreen()
  clearTimeout(zapTimer)
  dropPreview()
  lineup = []
  batch(() => {
    setDetails(null)
    setPicking(null)
    // Pages remember what was on them.
    setTrail((all) => all.map(({ view }) => ({ view })))
  })
  await call('lock.shut')
  const left = on.length ? await call<Channel[]>('cards', { ids: on.map((c) => c.id) }) : []
  resting = left
  keepOnly(left, on)
  await reload()
}

const onScreen = () => tiles.map(channelOn).filter((c): c is Channel => !!c)

/** Goes on with these of the channels that were on screen. */
function keepOnly(left: Channel[], on: Channel[]) {
  if (left.length === on.length) return
  if (!left.length) return stopWatching()
  know(left)
  const ahead = left.find((c) => c.id === playing()?.id) ?? left[0]
  setPlaying(ahead)
  if (!document.hidden) void player.arrange(left.map(target), ahead.id)
}

/** Stops these channels wherever they play, and takes them out of channel up and down. */
function stopPlaying(which: (channel: Channel) => boolean) {
  clearTimeout(zapTimer)
  lineup = lineup.filter((c) => !which(c))
  const on = onScreen()
  keepOnly(on.filter((c) => !which(c)), on)
}

/** After a source was turned off or removed. */
const stopGone = () => stopPlaying((c) => !state.providers.some((p) => p.id === c.provider && p.enabled))

export async function removeSource(id: string) {
  await call('source.remove', { id })
  await reload()
  stopGone()
}

/** The way out: the PIN goes, and with it every source it guarded. */
export async function forgetPin() {
  await call('lock.forget')
  await reload()
  stopGone()
  say('The PIN is gone')
}

/** The category behind an entry in a list, once the PIN is given. For a whole source that is its first one. */
export async function openCategory(category: Category): Promise<Category | null> {
  if (!category.shut) return category
  if (!(await allowed())) return null
  const all = await call<Category[]>('categories')
  return all.find((c) => (category.whole ? c.provider === category.provider && !c.hidden : c.id === category.id)) ?? null
}

// ---- pairing with another device ---------------------------------------------

/** The code to show while another device is sending its sources here. */
export const [pairCode, setPairCode] = createSignal<Code | null>(null)
/** Sources another device has just sent. */
export const [arrival, setArrival] = createSignal<{ sources: Arrival[]; computer: string } | null>(null)
let desk: PairDesk | undefined
/** A TV that looks for devices can't be found meanwhile, or it would find itself. */
export let whileGiving = (_on: boolean) => {}
export const dismissPairing = () => desk?.dismiss()

/** A TV does this all the time, a computer while the viewer asks for sources. */
export function answerCallers(line: CallerLine) {
  const own = desk = new PairDesk(line, call)
  own.oncode = setPairCode
  own.onarrival = (sources, computer) => void reload().then(() => setArrival({ sources, computer }))
  own.start()
  return own
}

/** Loads what is new about them while the viewer carries on. */
export function loadArrived({ sources, computer }: { sources: Arrival[]; computer: string }) {
  const changed = sources.filter((s) => s.playlistChanged || s.guideChanged)
  say(changed.length ? `Got ${listed(changed.map((s) => s.name))} from ${computer}. Channels are loading.` : `This ${platform.tv ? 'TV' : 'computer'} already has everything from ${computer}.`)
  void load(changed)
}

/** Every source's channels come before any guide: TVs load one thing at a time, and a guide can take minutes. */
async function load(sources: Arrival[]) {
  const done = await Promise.all(sources.map((s) => !s.playlistChanged || refresh(s.id, { playlist: true, guide: false }).then(() => true, () => false)))
  for (const [i, s] of sources.entries()) if (done[i] && s.guideChanged) void refresh(s.id, { playlist: false, guide: true }).catch(() => {})
}

// ---- playback --------------------------------------------------------------

/** The channels the viewer is browsing, for channel up and down. */
let lineup: Channel[] = []

const target = (channel: Channel) => ({ id: channel.id, provider: channel.provider })
const know = (channels: Channel[]) => setKnown(Object.fromEntries(channels.map((c) => [c.id, c])))
export const channelOn = (tile: TileState) => (tile.channel ? known[tile.channel] : undefined)
export const multi = () => tiles.length > 1

/** Plays a channel. With several on screen it takes the place of the one in front. */
export function watch(channel: Channel, from?: Channel[]) {
  clearTimeout(zapTimer)
  if (from) lineup = from
  know([channel])
  // Before the player opens: opening it ends previews, and this takes over a
  // preview of the same channel.
  void player.play(target(channel))
  batch(() => {
    setPlaying(channel)
    setDetails(null)
    openPlayer()
  })
  void call('recent', { id: channel.id }).then(() => setRevision((n) => n + 1))
}

export async function zap(step: 1 | -1) {
  const current = playing()
  if (!current) return
  let at = lineup.findIndex((c) => c.id === current.id)
  if (at === -1) {
    lineup = (await call<{ items: Channel[] }>('channels', { group: `${current.provider}|${current.group}`, limit: 500 })).items
    at = lineup.findIndex((c) => c.id === current.id)
  }
  // Channels already on screen are passed over.
  const taken = new Set(tiles.map((t) => t.channel))
  let next: Channel | undefined
  for (let i = 1; i < lineup.length && !next; i++) {
    const c = lineup[(((at + step * i) % lineup.length) + lineup.length) % lineup.length]
    if (c.id !== current.id && !taken.has(c.id)) next = c
  }
  if (!next) return
  const chosen = next
  setPlaying(chosen)
  clearTimeout(zapTimer)
  // Skipping quickly through channels opens only the one that sticks.
  zapTimer = setTimeout(() => watch(chosen), 350)
}
let zapTimer: ReturnType<typeof setTimeout>

/** The channel watched before the one in front. Coax remembers it after a restart too. */
export async function lastWatched(): Promise<Channel | undefined> {
  const { items } = await call<{ items: Channel[] }>('channels', { list: 'recents', limit: 20 })
  const taken = tiles.filter((t) => t.id !== front()).map((t) => t.channel)
  return items.find((c) => c.id !== playing()?.id && !taken.includes(c.id))
}

/** Goes back to it, so that doing this again returns here. */
export async function lastChannel() {
  const channel = await lastWatched()
  if (channel) watch(channel)
  else say('There’s no other channel to go back to yet')
}

/** A TV app in the background gives its streams back, and picks up on return. */
export function background(hidden: boolean) {
  dropPreview()
  if (!platform.tv) return
  const channel = playing()
  if (hidden) {
    resting = channel ? tiles.map(channelOn).filter((c): c is Channel => !!c) : []
    if (channel) void player.stop()
  } else if (channel) {
    void player.arrange((resting.length ? resting : [channel]).map(target), channel.id)
  }
  // Whoever turns the TV on next may be somebody else.
  if (hidden) void lockUp()
}
let resting: Channel[] = []

// ---- picture in picture ----------------------------------------------------

/** Coax's window is small and stays on top, with nothing in it but what is playing. */
export const [pip, setPip] = createSignal(false)

export async function enterPip() {
  if (!platform.pip || !playing() || pip()) return
  dropPreview()
  batch(() => {
    setDetails(null)
    setPicking(null)
    setPip(true)
  })
  await platform.pip.enter().catch(() => leavePip())
}

/** Back to how Coax was. With nothing left to watch it stays out of the way instead. */
export async function leavePip(away = false) {
  if (!pip()) return
  await platform.pip!.leave(away).catch(() => {})
  setPip(false)
}

// ---- several channels at once ----------------------------------------------

export function watchTogether(channels: Channel[], ahead = playing()?.id) {
  if (!channels.length) return stopWatching()
  clearTimeout(zapTimer)
  const first = channels.find((c) => c.id === ahead) ?? channels[0]
  know(channels)
  void player.arrange(channels.map(target), first.id)
  batch(() => {
    setPlaying(first)
    setPicking(null)
    setDetails(null)
    setSolo(false)
    openPlayer()
  })
  // The one in front goes in last, as the latest.
  const seen = [...channels.filter((c) => c !== first), first]
  void Promise.all(seen.map(({ id }) => call('recent', { id }))).then(() => setRevision((n) => n + 1))
}

/** Moves the ring, and with it the sound, to another channel on screen. */
export function focusTile(tile: TileState) {
  if (tile.id === front()) return
  clearTimeout(zapTimer)
  const channel = channelOn(tile)
  player.focus(tile.id)
  if (channel) setPlaying(channel)
}

export function removeTile(tile: TileState) {
  const at = tiles.findIndex((t) => t.id === tile.id)
  const rest = tiles.filter((t) => t.id !== tile.id).map(channelOn).filter((c): c is Channel => !!c)
  // The next one along takes over the sound if this one had it.
  watchTogether(rest, tile.id === front() ? rest[Math.min(at, rest.length - 1)]?.id : undefined)
}

/** Opens the picker with what is on screen already chosen, plus one more if asked. */
export function openPicker(extra?: Channel) {
  dropPreview()
  batch(() => {
    setPicking(tiles.map(channelOn).filter((c): c is Channel => !!c))
    setDetails(null)
  })
  if (extra && !picking()!.some((c) => c.id === extra.id)) togglePick(extra)
}

export function togglePick(channel: Channel) {
  const list = picking() ?? []
  if (list.some((c) => c.id === channel.id)) return void setPicking(list.filter((c) => c.id !== channel.id))
  if (list.length >= player.capacity) return say(`This device can show ${player.capacity} channels at once.`)
  const source = state.providers.find((p) => p.id === channel.provider)
  const max = source?.maxConnections ?? 1
  if (max > 0 && list.filter((c) => c.provider === channel.provider).length >= max) {
    return say(`${source?.name ?? 'This source'} allows ${max} ${max === 1 ? 'stream' : 'streams'} at once. If your plan includes more, raise the limit in Settings.`)
  }
  setPicking([...list, channel])
}

function silence() {
  clearTimeout(zapTimer)
  batch(() => {
    setSolo(false)
    setPlaying(null)
  })
  void player.stop()
}

export function stopWatching() {
  batch(() => {
    silence()
    if (theatre()) back()
  })
}

export async function setVolume(volume: number) {
  const next = Math.round(Math.min(1, Math.max(0, volume)) * 20) / 20
  setMuted(false)
  setState('prefs', 'volume', next)
  player.sound(next, false)
  clearTimeout(volumeTimer)
  volumeTimer = setTimeout(() => void call('prefs.set', { volume: next }), 800)
}
let volumeTimer: ReturnType<typeof setTimeout>

export function toggleMute() {
  setMuted(!muted())
  player.sound(state.prefs.volume, muted())
}

// ---- previews --------------------------------------------------------------

const PREVIEW_LASTS = 3 * 60_000
let previewTimer: ReturnType<typeof setTimeout>
let wanted: { channel: Channel; host: () => HTMLElement | undefined; layout: Layout } | null = null

/** Starts a preview once the viewer has stayed on a channel for a moment. */
export function wantPreview(channel: Channel, host: () => HTMLElement | undefined, layout: Layout) {
  if (wanted?.channel.id === channel.id && wanted.host() === host()) return
  dropPreview()
  if (!state.prefs.previews || theatre() || pip()) return
  wanted = { channel, host, layout }
  previewTimer = setTimeout(retryPreview, state.prefs.previewDelayMs)
}

export function retryPreview() {
  const el = wanted?.host()
  if (!wanted || !el || !el.isConnected || document.hidden) return
  // An idle screen shouldn't hold one of the account's streams all evening.
  clearTimeout(previewTimer)
  previewTimer = setTimeout(dropPreview, PREVIEW_LASTS)
  void player.startPreview({ id: wanted.channel.id, provider: wanted.channel.provider }, el, wanted.layout)
}

export function dropPreview() {
  clearTimeout(previewTimer)
  wanted = null
  void player.stopPreview()
}

// ---- getting around --------------------------------------------------------

type Spot = Place<ViewName | 'player'>
const [trail, setTrail] = createSignal<Spot[]>([])
/** Asks the page on screen how to find its way back to how it looks now. */
let keeper: (() => unknown) | null = null
let returning: Spot | null = null

/**
 * For a page to call as it opens. `save` is asked when the viewer moves on; if
 * Back brings them here again, the page gets that answer to start from.
 */
export function recall<T>(page: ViewName, save: () => T): T | undefined {
  keeper = save
  onCleanup(() => { if (keeper === save) keeper = null })
  const memory = returning?.view === page ? returning.memory : undefined
  returning = null
  return memory as T | undefined
}

const here = (): Spot => (theatre() ? { view: 'player' } : { view: view(), memory: keeper?.() })

/** Where Back leads: the way the viewer came, and in the end Home. */
const behind = (): { to: Spot; rest: Spot[] } | null =>
  retrace(trail(), (place) => place !== 'player' || !!playing()) ?? (theatre() || view() !== 'home' ? { to: { view: 'home' }, rest: [] } : null)
export const previous = () => behind()?.to.view ?? null

/** Returns to the previous place as it was left. False when there is none. */
export function back(): boolean {
  const way = behind()
  if (!way) return false
  const { to, rest } = way
  dropPreview()
  batch(() => {
    setTrail(rest)
    if (to.view === 'player') return void setTheatre(true)
    // A page still open under the player is just as it was.
    if (to.view !== view()) {
      returning = to
      setViewArg(null)
      setView(to.view)
    }
    setTheatre(false)
  })
  return true
}

export function openPlayer() {
  if (theatre()) return
  batch(() => {
    setTrail(follow(trail(), here(), 'player'))
    setTheatre(true)
  })
}

/** The guide opens on whatever is being watched. */
export function openGuide() {
  const id = playing()?.id ?? null
  // A channel that failed leaves nothing to keep in the corner.
  if (main.phase === 'failed' && !multi()) silence()
  go('guide', id)
}

export function go(next: ViewName, arg: string | null = null) {
  dropPreview()
  batch(() => {
    if (theatre() || view() !== next) setTrail(follow(trail(), here(), next))
    returning = null
    setViewArg(arg)
    setView(next)
    setTheatre(false)
  })
}
