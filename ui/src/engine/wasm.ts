import CoreWorker from './core.worker?worker&inline'
import type { Request } from './core.worker'
import { now, StreamFailure, type Engine, type Facts, type OpenedStream, type OpenOptions, type Progress } from './types'
import { Vault } from './vault'

interface Plan { playlists: string[]; guides: string[]; account: string | null; userAgent: string; shiftMin: number }
interface StreamInfo { provider: string; channel: string; name: string; urls: string[]; spares: string[]; userAgent: string | null; referer: string | null }

/** How each TV platform reaches the network. */
export interface Net {
  get(url: string, headers: Record<string, string>): Promise<Response>
  /** A local address that fetches `url`, for players that can't do it as needed. */
  relay?(url: string, headers: Record<string, string>, type?: string): Promise<string | null>
}

/** Guide window for TVs, which have a fraction of a desktop's memory. */
const TV_GUIDE = { beforeMin: 90, afterMin: 24 * 60, descChars: 220 }
/** Unprocessed chunks allowed in flight, so a slow TV isn't buried in data. */
const IN_FLIGHT = 8
/** How long a provider may take to answer about the account. */
const ACCOUNT_WAIT = 15_000
/** An account page is a few hundred bytes. More than this is something else. */
const ACCOUNT_PAGE = 256 * 1024

/** TV apps: the Rust core as WebAssembly in a worker, with encrypted IndexedDB. */
export class WasmEngine implements Engine {
  private worker!: Worker
  private vault = new Vault()
  private next = 1
  private waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>()

  /** `players` lists what the device can use, best first. */
  constructor(private net: Net, private players: OpenedStream['player'][]) {}

  async init() {
    await this.vault.open()
    this.start()
    await this.restore()
  }

  private start() {
    this.worker = new CoreWorker()
    this.worker.onmessage = ({ data }) => {
      const call = this.waiting.get(data.id)
      this.waiting.delete(data.id)
      if (!call) return
      if (data.error === undefined) return call.ok(data.result)
      if (data.fatal) void this.restart()
      call.fail(new Error(data.fatal ? 'Coax ran out of memory. Hide some categories and try again.' : data.error))
    }
  }

  private async restart() {
    this.worker.terminate()
    for (const { fail } of this.waiting.values()) fail(new Error('Coax had to restart its engine.'))
    this.waiting.clear()
    this.start()
    await this.restore()
  }

  private async restore() {
    const config = await this.vault.read('config')
    if (!config) return
    const text = new TextDecoder().decode(config)
    await this.core('host.load', { config: text })
    for (const { id } of JSON.parse(text).providers as { id: string }[]) {
      for (const kind of [0, 1] as const) {
        const data = await this.vault.read(`${id}/${kind}`)
        if (data) await this.send({ op: 'import', kind, id, data }, [data])
      }
    }
  }

  private send<T>(request: Request, transfer: Transferable[] = []): Promise<T> {
    const id = this.next++
    return new Promise<T>((ok, fail) => {
      this.waiting.set(id, { ok: ok as (v: unknown) => void, fail })
      this.worker.postMessage({ id, request }, transfer)
    })
  }

  /** As text, because a worker refuses the live objects the interface may pass. */
  private core<T>(method: string, params: object = {}) {
    return this.send<T>({ op: 'call', body: JSON.stringify({ method, params, now: now() }) })
  }

  async call<T>(method: string, params: object = {}): Promise<T> {
    const result = await this.core<T>(method, params)
    await this.persist()
    if (method === 'source.remove') {
      const { id } = params as { id: string }
      await Promise.all([this.vault.remove(`${id}/0`), this.vault.remove(`${id}/1`)])
    }
    return result
  }

  private async persist() {
    const config = await this.core<string | null>('host.save')
    if (config === null) return
    // In turn, so that a slow write can't undo a newer one.
    const write = this.saving.then(() => this.vault.write('config', new TextEncoder().encode(config)))
    this.saving = write.catch(() => {})
    await write
  }

  private saving: Promise<void> = Promise.resolve()

  private async download(url: string, headers: Record<string, string>, kind: 0 | 1, on: (count: number, bytes: number) => void) {
    let response: Response
    try {
      response = await this.net.get(url, headers)
    } catch {
      throw new Error("Coax couldn't reach the source. Check the connection.")
    }
    if (!response.ok) throw new Error((await this.failure(response.status, await page(response, 2048).catch(() => ''), false, true)).message)
    const reader = response.body!.getReader()
    const pending: Promise<void>[] = []
    let bytes = 0
    let broken: Error | null = null
    for (;;) {
      const { done, value } = await reader.read()
      if (done || broken) break
      bytes += value.length
      const data = value.byteLength === value.buffer.byteLength ? value.buffer : value.slice().buffer
      pending.push(
        this.send<number>({ op: 'feed', kind, data: data as ArrayBuffer }, [data as ArrayBuffer]).then(
          (count) => on(count, bytes),
          (error) => { broken = error },
        ),
      )
      if (pending.length >= IN_FLIGHT) await pending.shift()
    }
    await Promise.all(pending)
    if (broken) throw broken
  }

  /** One source at a time: the core holds a single open playlist and guide. */
  refresh(id: string, what: { playlist: boolean; guide: boolean }, on: (p: Progress) => void) {
    const done = this.loading.then(() => this.load(id, what, on))
    this.loading = done.catch(() => {})
    return done
  }

  private loading: Promise<void> = Promise.resolve()

  private async load(id: string, what: { playlist: boolean; guide: boolean }, on: (p: Progress) => void) {
    const save = async (kind: 0 | 1) => this.vault.write(`${id}/${kind}`, await this.send<ArrayBuffer>({ op: 'export', kind, id }))
    const failed = async (guide: boolean, error: unknown) => {
      await this.core('host.failed', { id, guide, error: (error as Error).message })
      await this.persist()
    }
    if (what.playlist) {
      try {
        const plan = await this.core<Plan>('host.plan', { id })
        await this.core('playlist.begin')
        for (const url of plan.playlists) {
          await this.download(url, headersFor(plan.userAgent), 0, (count, bytes) => on({ id, stage: 'playlist', count, bytes }))
        }
        await this.core('playlist.end', { id })
        await save(0)
        on({ id, stage: 'playlist', count: 0, bytes: 0, done: true })
      } catch (error) {
        await failed(false, error)
        // A plan that has ended is a common reason.
        await this.account(id)
        await this.persist()
        throw error
      }
    }
    // The channel links can hold the login, so this runs after loading them.
    // A provider that takes its time over it doesn't hold up the guide.
    const asked = this.account(id).then(() => on({ id, stage: 'account', count: 0, bytes: 0, done: true }))
    if (what.guide) {
      // A playlist can name its own guide, so plan again after loading it.
      const plan = await this.core<Plan>('host.plan', { id })
      if (plan.guides.length) {
        await this.core('guide.begin', { id, ...TV_GUIDE, shiftMin: plan.shiftMin })
        let loaded = 0
        let problem: unknown = null
        for (const url of plan.guides) {
          try {
            await this.download(url, headersFor(plan.userAgent), 1, (count, bytes) => on({ id, stage: 'guide', count, bytes }))
            await this.core('guide.next')
            loaded++
          } catch (error) {
            problem = error
            await this.core('guide.next').catch(() => {})
          }
        }
        if (loaded) {
          await this.core('guide.end', { id })
          await save(1)
        }
        if (problem) await failed(true, problem)
      }
      on({ id, stage: 'guide', count: 0, bytes: 0, done: true })
    }
    await asked
    await this.persist()
  }

  /**
   * Asks when the plan ends and how many streams it allows. Not every provider
   * says, and nothing depends on it, so problems stay out of sight.
   */
  private async account(id: string) {
    try {
      const { account, userAgent } = await this.core<Plan>('host.plan', { id })
      let body: string | null = null
      if (account) {
        const late = new Promise<never>((_, fail) => setTimeout(() => fail(new Error('No answer in time')), ACCOUNT_WAIT))
        body = await Promise.race([this.net.get(account, headersFor(userAgent)).then((r) => page(r, ACCOUNT_PAGE)), late])
      }
      await this.core('host.account', { id, body })
    } catch { /* asked again later */ }
  }

  private failure(status: number, body: string, othersOpen: boolean, download = false) {
    return this.core<{ kind: StreamFailure['kind']; message: string }>('failure', { status, body, othersOpen, download })
  }

  async open(channel: string, options: OpenOptions): Promise<OpenedStream> {
    const info = await this.core<StreamInfo>('host.stream', { id: channel })
    // Every link with the preferred player first, then with the next one.
    const urls = options.spare && info.spares.length ? info.spares : info.urls
    const choices = this.players.flatMap((player) => urls.map((url) => ({ player, url })))
    const attempt = options.attempt ?? 0
    const choice = attempt < choices.length && choices[((options.first ?? 0) + attempt) % choices.length]
    if (!choice) throw new StreamFailure('format', "This device can't play the channel's video format.")
    const headers = headersFor(info.userAgent)
    if (info.referer) headers['Referer'] = info.referer
    const kind = /\.m3u8?($|\?)/i.test(choice.url) ? 'hls' : 'ts'
    // The relay keeps private links out of the web engine, sends headers the TV's
    // player can't, and reads hosts a page may not. HLS playlists stay direct:
    // their links are relative to the source.
    const relayed = kind === 'ts' ? await this.net.relay?.(choice.url, headers, 'video/mp2t') : null
    const status = relayed ? () => fetch(`${relayed}/status`).then((r) => r.json() as Promise<{ status: number; said: string }>) : undefined
    const facts = relayed ? () => fetch(`${relayed}/facts`).then((r) => r.json() as Promise<Facts>) : undefined
    return { token: channel, player: choice.player, url: relayed || choice.url, headers, othersOpen: options.othersOpen, kind, status, facts }
  }

  /** The player has let go already; give the source a moment to notice. */
  close() {
    return new Promise<void>((done) => setTimeout(done, 250))
  }
}

/** The text of a small page, giving up on one that turns out to be large. */
async function page(response: Response, most: number) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    text += decoder.decode(value, { stream: true })
    if (text.length > most) {
      void reader.cancel()
      return text
    }
  }
}

function headersFor(userAgent: string | null): Record<string, string> {
  return userAgent ? { 'User-Agent': userAgent } : {}
}
