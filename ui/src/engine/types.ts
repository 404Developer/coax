export interface Programme {
  title: string
  start: number
  stop: number
  subtitle?: string
  desc?: string
  category?: string
  icon?: string
  episode?: string
  isNew?: boolean
}

export interface Channel {
  id: string
  provider: string
  name: string
  title: string
  number: number
  group: string
  region?: string
  quality?: string
  logo?: string
  favourite?: boolean
  guided?: boolean
  now?: Programme
  next?: Programme
}

export interface GuideRow extends Channel {
  programmes: Programme[]
}

export interface HomeRow {
  id: string
  title: string
  group: string | null
  items: Channel[]
}

export interface Category {
  id: string
  name: string
  provider: string
  count: number
  hidden: boolean
  pinned: boolean
  locked: boolean
  /** Out of reach until the PIN is given. */
  shut: boolean
  /** Stands for a whole locked source, whose categories stay secret. */
  whole?: boolean
}

export interface Field {
  key: string
  label: string
  help: string
  placeholder: string
  kind: 'url' | 'text' | 'password'
  secret: boolean
  required: boolean
}

export interface Adapter {
  id: string
  label: string
  about: string
  fields: Field[]
}

export interface Source {
  id: string
  name: string
  adapter: string
  settings: Record<string, string>
  epgUrls: string[]
  usePlaylistEpg: boolean
  playlistRefreshMin: number
  epgRefreshMin: number
  maxConnections: number
  /** Follow what the provider says the plan allows. */
  autoConnections: boolean
  reservedConnections: number
  previews: boolean
  streamFormat: 'auto' | 'ts' | 'hls'
  userAgent: string
  epgShiftMin: number
  enabled: boolean
}

/** What the provider says about the plan behind a source. */
export interface Account {
  /** The provider's word, such as "active", "expired" or "banned". */
  state: string
  /** 0 when it names no end date. */
  expires: number
  trial: boolean
  /** 0 when it doesn't say. */
  streams: number
}

export interface SourceState extends Source {
  stats: { channels: number; groups: number; onDemand: number; programmes: number; linked: number; hasPlaylistEpg: boolean }
  status: { playlistAt: number; playlistError: string | null; epgAt: number; epgError: string | null; accountAt: number; account: Account | null }
}

export interface Prefs {
  previews: boolean
  previewSound: boolean
  previewDelayMs: number
  clock: 'auto' | '12' | '24'
  hiddenGroups: string[]
  pinnedGroups: string[]
  intro: boolean
  volume: number
  updates: boolean
  /** Minutes without a key press before playing stops. 0 is off. */
  sleepAfterMin: number
  /** Say why a channel had to be converted, not only that it was. */
  explainConversion: boolean
  /** Show how well a channel plays, on top of it. */
  playbackInfo: boolean
  /** Android TV: set the screen to the channel's own rate of pictures. */
  matchRate: boolean
}

export interface AppState {
  providers: SourceState[]
  adapters: Adapter[]
  prefs: Prefs
  favourites: string[]
  recents: string[]
  /** `on` holds the ids of locked sources and categories. */
  lock: { pin: boolean; open: boolean; on: string[] }
}

export interface Filter {
  group?: string
  list?: 'favourites' | 'recents'
  provider?: string
  guided?: boolean
}

export interface Progress {
  id: string
  stage: 'playlist' | 'guide' | 'account'
  /** Channels or programmes read so far. */
  count: number
  bytes: number
  done?: boolean
}

export type FailureKind = 'limit' | 'auth' | 'missing' | 'server' | 'offline' | 'format'

export class StreamFailure extends Error {
  kind: FailureKind
  /** What the player itself reported, for whoever looks into it. */
  detail?: string
  constructor(kind: FailureKind, message: string, detail?: string) {
    super(message)
    this.kind = kind
    this.detail = detail
  }
}

/** What whoever fetches the stream knows about it. */
export interface Facts {
  /** As in "H.264 video, AAC sound". */
  formats?: string
  picture?: { width: number; height: number; fields: 'topFirst' | 'bottomFirst' | null } | null
  /** Times the source broke off and was joined again below the player. */
  joins: number
  /** Things put right in the stream on the way. */
  repairs?: number
}

/** What a player needs to start. Private links appear only on the TV apps. */
export interface OpenedStream {
  token: string
  url: string
  kind: 'ts' | 'hls'
  player: 'native' | 'mse'
  othersOpen: boolean
  headers?: Record<string, string>
  /** What the source answered, for players that only say that they failed. */
  status?(): Promise<{ status: number; said: string }>
  /** Shown in the player when the stream had to be converted. */
  converted?: string
  /** Why, in a sentence or two. */
  why?: string
  /** The host read the formats and this player decodes them, so a slow start is the source's doing. */
  known?: boolean
  /** Which channel it is, for what is remembered about one. */
  channel?: string
  facts?(): Promise<Facts | null>
}

export interface OpenOptions {
  /** Ask the host to convert, after direct playback failed. */
  convert?: boolean
  /** What the player reported then. */
  reason?: string
  /** Which candidate link to use, counting from 0. */
  attempt?: number
  /** Which of them to try first. */
  first?: number
  /** Reconnecting to the usual link failed: try another form of it. */
  spare?: boolean
  /** Whether this app already has other streams open on the source. */
  othersOpen: boolean
}

export interface Engine {
  init(): Promise<void>
  call<T>(method: string, params?: object): Promise<T>
  refresh(id: string, what: { playlist: boolean; guide: boolean }, on: (p: Progress) => void): Promise<void>
  /** Rejects promptly when `signal` aborts, with nothing left open. */
  open(channel: string, options: OpenOptions, signal: AbortSignal): Promise<OpenedStream>
  /** Resolves when the upstream connection is really closed. */
  close(stream: OpenedStream): Promise<void>
}

export const now = () => Math.floor(Date.now() / 1000)
