// How much of a channel to have in hand. It follows how long the source goes
// quiet, and grows each time the channel runs dry. So a good channel starts
// fast and stays close to live, and a bad one stops less and less often.

/** Seconds, after running dry once, twice and so on. */
const SIZES = [2, 4, 6, 8]
/** More than this isn't live any more. */
const MOST = 10
/** Behaving for this long takes one time back, and forgets how long it was quiet. */
const CALM = 10 * 60_000
/** Shorter silences are how sources normally send. */
const QUIET = 1

interface Trouble { times: number; at: number; quiet: number; quietAt: number }

/** Kept while Coax runs, so a channel that is opened again starts where it was. */
const troubles = new Map<string, Trouble>()

export class Cushion {
  constructor(private channel = '', private now: () => number = Date.now) {}

  private get known(): Trouble {
    const known = troubles.get(this.channel)
    if (!known) return { times: 0, at: 0, quiet: 0, quietAt: 0 }
    const { times, at, quiet, quietAt } = known
    return { at, quietAt, times: Math.max(0, times - Math.floor((this.now() - at) / CALM)), quiet: this.now() - quietAt < CALM ? quiet : 0 }
  }

  /** Seconds to have in hand; 0 for a channel that has given no trouble. */
  get size() {
    const { times, quiet } = this.known
    const learnt = times ? SIZES[Math.min(times, SIZES.length) - 1] : 0
    return Math.max(learnt, quiet ? Math.min(Math.ceil(quiet + 0.5), MOST) : 0)
  }

  /** The channel ran dry. */
  dry() {
    const { known } = this
    troubles.set(this.channel, { ...known, times: Math.min(known.times, SIZES.length - 1) + 1, at: this.now() })
  }

  /** The source sent nothing for this many seconds. */
  silence(seconds: number) {
    const { known } = this
    if (seconds >= QUIET && seconds >= known.quiet) troubles.set(this.channel, { ...known, quiet: seconds, quietAt: this.now() })
  }
}

/** Times how long a stream stops growing. */
export class Silence {
  private end = NaN
  private since = 0

  /** Takes where the stream ends now, and says how long it had stood still if it has just grown. */
  ended(at: number, now: number) {
    if (at === this.end) return 0
    const quiet = Number.isNaN(this.end) ? 0 : (now - this.since) / 1000
    this.end = at
    this.since = now
    return quiet
  }
}
