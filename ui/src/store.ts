import { batch, createSignal } from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import { now, type AppState, type Channel, type Prefs, type Progress, type Programme, type Source } from './engine/types'
import type { Platform } from './platform'
import { ConnectionLedger } from './playback/ledger'
import { PlaybackManager, type Layout, type MainState, type PreviewState } from './playback/manager'
import { StreamFailure } from './engine/types'

export type ViewName = 'home' | 'guide' | 'channels' | 'search' | 'saved' | 'settings'
export interface Details { channel: Channel; programme?: Programme }

export let platform: Platform
export let player: PlaybackManager

const [state, setState] = createStore<AppState>({
  providers: [], adapters: [], favourites: [], recents: [],
  prefs: { previews: true, previewDelayMs: 800, clock: 'auto', hiddenGroups: [], pinnedGroups: [], intro: false, volume: 1 },
})
const [main, setMain] = createStore<MainState>({} as MainState)
const [preview, setPreview] = createStore<PreviewState>({ channel: null, playing: false, refusal: null })
export { state, main, preview }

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
  }, backend.decoders)
  player = new PlaybackManager(loaded.engine, backend, ledger)
  player.onchange = () => batch(() => {
    setMain(reconcile(player.main))
    setPreview(reconcile(player.preview))
  })
  player.onlimit = (id) => {
    const name = state.providers.find((p) => p.id === id)?.name ?? 'This source'
    say(`${name} is in use on another device. Previews are paused for a few minutes.`)
  }
  setMain(reconcile(player.main))
  await reload()
  setInterval(() => setClock(now()), 5000)
  setInterval(() => void refreshStale(), 60_000)
}

export async function reload() {
  const next = await call<AppState>('state')
  batch(() => {
    setState(reconcile(next))
    setRevision((n) => n + 1)
  })
  if (player) player.sound(next.prefs.volume, muted())
}

export function say(message: string) {
  setToast(message)
  setTimeout(() => setToast((current) => (current === message ? null : current)), 6000)
}

// ---- sources ---------------------------------------------------------------

export async function refresh(id: string, what = { playlist: true, guide: true }) {
  if (work[id]) return
  setWork(id, { id, stage: what.playlist ? 'playlist' : 'guide', count: 0, bytes: 0 })
  try {
    await platform.engine.refresh(id, what, (p) => {
      setWork(id, p)
      if (p.stage === 'playlist' && p.done) void reload()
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
    if (what.playlist || what.guide) await refresh(source.id, what).catch(() => {})
  }
}
const tried = new Map<string, number>()

function hasGuide(source: AppState['providers'][number]) {
  return source.epgUrls.length > 0 || source.adapter !== 'm3u' || (source.usePlaylistEpg && source.stats.hasPlaylistEpg)
}

export async function saveSource(source: Partial<Source>) {
  const result = await call<{ id: string; playlistChanged: boolean; guideChanged: boolean }>('source.save', { source })
  await reload()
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

// ---- playback --------------------------------------------------------------

/** The channels the viewer is browsing, for channel up and down. */
let lineup: Channel[] = []

export function watch(channel: Channel, from?: Channel[]) {
  if (from) lineup = from
  // Before the player opens: opening it ends previews, and this takes over a
  // preview of the same channel.
  void player.play({ id: channel.id, provider: channel.provider })
  batch(() => {
    setPlaying(channel)
    setDetails(null)
    setTheatre(true)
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
  const next = lineup[(at + step + lineup.length) % lineup.length]
  if (!next || next.id === current.id) return
  setPlaying(next)
  clearTimeout(zapTimer)
  // Skipping quickly through channels opens only the one that sticks.
  zapTimer = setTimeout(() => watch(next), 350)
}
let zapTimer: ReturnType<typeof setTimeout>

/** A TV app in the background gives its streams back, and picks up on return. */
export function background(hidden: boolean) {
  dropPreview()
  const channel = playing()
  if (!platform.tv || !channel) return
  if (hidden) void player.stop()
  else void player.play({ id: channel.id, provider: channel.provider })
}

export function stopWatching() {
  clearTimeout(zapTimer)
  batch(() => {
    setTheatre(false)
    setPlaying(null)
  })
  void player.stop()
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
  if (!state.prefs.previews || theatre()) return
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

export function go(next: ViewName, arg: string | null = null) {
  dropPreview()
  batch(() => {
    setViewArg(arg)
    setView(next)
    setTheatre(false)
  })
}
