// Counts every stream Coax holds open, per source, so previews can never push an
// account past its limit or starve the main player.

/** `tile` is a main channel that shares the screen with others. */
export type Role = 'main' | 'tile' | 'preview'

export interface SourceLimits {
  /** 0 means unlimited. */
  max: number
  /** Connections previews must leave free for other devices. */
  reserved: number
  previews: boolean
}

export type Refusal = 'off' | 'busy' | 'device' | 'paused'

interface Lease {
  source: string
  role: Role
}

export class ConnectionLedger {
  private leases = new Map<number, Lease>()
  private next = 1
  private pausedUntil = new Map<string, number>()
  private waiters = new Set<() => void>()

  constructor(
    private limits: (source: string) => SourceLimits,
    /** Videos the device can decode at once. */
    private decoders: number,
    private clock: () => number = Date.now,
    /** Providers notice a closed stream a moment late. */
    private settleMs = 400,
    /** Channels that may share the screen, which can be more than is certain to work. */
    private together = decoders,
  ) {}

  max(source: string) { return this.limits(source).max }

  open(source: string, role?: Role) {
    let count = 0
    for (const lease of this.leases.values()) {
      if (lease.source === source && (!role || lease.role === role)) count++
    }
    return count
  }

  /** Why a preview may not start now, or null when it may. */
  refusal(source: string): Refusal | null {
    const { max, reserved, previews } = this.limits(source)
    if (!previews) return 'off'
    if ((this.pausedUntil.get(source) ?? 0) > this.clock()) return 'paused'
    if (this.leases.size >= this.decoders) return 'device'
    if ([...this.leases.values()].some((lease) => lease.role === 'preview')) return 'busy'
    if (max > 0 && this.open(source) + 1 > max - reserved) return 'busy'
    return null
  }

  private fits(source: string, role: Role) {
    const { max } = this.limits(source)
    // A channel on its own waits until the one before it has let go of the decoder.
    return this.leases.size < (role === 'tile' ? this.together : this.decoders) && (max === 0 || this.open(source) < max)
  }

  /**
   * Takes a connection. Previews are refused outright when there is no room;
   * the main player waits for streams that are still closing.
   */
  async take(source: string, role: Role, timeoutMs = 4000): Promise<number | null> {
    if (role === 'preview') return this.refusal(source) === null ? this.add(source, role) : null
    const deadline = this.clock() + timeoutMs
    while (!this.fits(source, role)) {
      const left = deadline - this.clock()
      if (left <= 0) return null
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); this.waiters.delete(done); resolve() }
        const timer = setTimeout(done, left)
        this.waiters.add(done)
      })
    }
    return this.add(source, role)
  }

  private add(source: string, role: Role) {
    const id = this.next++
    this.leases.set(id, { source, role })
    return id
  }

  /** A preview that becomes the main player keeps its connection. */
  promote(id: number) {
    const lease = this.leases.get(id)
    if (lease) lease.role = 'main'
  }

  /** Gives a connection back once `closed` settles and the provider had time to notice. */
  async release(id: number, closed: Promise<unknown> = Promise.resolve()) {
    const lease = this.leases.get(id)
    if (!lease) return
    await closed.catch(() => {})
    const { max } = this.limits(lease.source)
    // Only accounts near their limit need the pause.
    if (max > 0 && this.open(lease.source) >= max) await new Promise((r) => setTimeout(r, this.settleMs))
    this.leases.delete(id)
    this.waiters.forEach((wake) => wake())
  }

  /** The source refused a stream: stop previewing on it for a while. */
  pausePreviews(source: string, ms: number) {
    this.pausedUntil.set(source, this.clock() + ms)
  }

  resumePreviews(source: string) {
    this.pausedUntil.delete(source)
  }
}
