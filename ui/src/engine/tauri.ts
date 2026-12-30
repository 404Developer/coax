import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { now, StreamFailure, type Engine, type Facts, type OpenedStream, type OpenOptions, type Progress } from './types'

/** Codecs WebView2 decodes here; anything else is converted by the host. */
function codecs() {
  const can = (type: string) => 'MediaSource' in window && MediaSource.isTypeSupported(type)
  return {
    hevc: can('video/mp4; codecs="hvc1.1.6.L120.B0"'),
    ac3: can('audio/mp4; codecs="ac-3"'),
    eac3: can('audio/mp4; codecs="ec-3"'),
  }
}

/** Windows: parsing, storage, networking and conversion all live in Rust. */
export class TauriEngine implements Engine {
  private listeners = new Set<(p: Progress) => void>()

  async init() {
    await listen<Progress>('progress', (event) => this.listeners.forEach((on) => on(event.payload)))
    await invoke('ready')
  }

  call<T>(method: string, params: object = {}) {
    return invoke<T>('call', { method, params, now: now() })
  }

  async refresh(id: string, what: { playlist: boolean; guide: boolean }, on: (p: Progress) => void) {
    const mine = (p: Progress) => { if (p.id === id) on(p) }
    this.listeners.add(mine)
    try {
      await invoke('refresh', { id, ...what })
    } finally {
      this.listeners.delete(mine)
    }
  }

  private request = 0

  async open(channel: string, options: OpenOptions, signal: AbortSignal) {
    const request = ++this.request
    signal.addEventListener('abort', () => void invoke('cancel_open', { request }), { once: true })
    try {
      const opened = await invoke<Pick<OpenedStream, 'token' | 'url' | 'kind' | 'converted' | 'why' | 'known'>>('open_stream', { channel, request, options: { ...options, ...codecs() } })
      return { ...opened, player: 'mse' as const, othersOpen: options.othersOpen, facts: () => invoke<Facts | null>('stream_facts', { token: opened.token }) }
    } catch (error) {
      const failure = error as { kind?: StreamFailure['kind']; message?: string }
      throw new StreamFailure(failure.kind ?? 'server', failure.message ?? String(error))
    }
  }

  close(stream: OpenedStream) {
    return invoke<void>('close_stream', { token: stream.token })
  }
}
