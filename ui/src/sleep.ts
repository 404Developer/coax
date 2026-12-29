/** How long the notice is up before the sleep timer stops playing. */
const NOTICE_MS = 60_000

/**
 * What the sleep timer makes of a viewer who hasn't pressed anything for `idle`
 * ms. It counts from the last press, so it never cuts off someone who is awake
 * and using Coax. `after` is in minutes; 0 means the timer is off.
 */
export function drowsiness(idle: number, after: number): 'awake' | 'asking' | 'asleep' {
  if (!after) return 'awake'
  const left = after * 60_000 - idle
  return left <= 0 ? 'asleep' : left <= NOTICE_MS ? 'asking' : 'awake'
}
