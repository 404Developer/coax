// The places the viewer came through, for Back.

export interface Place<View extends string = string> {
  view: View
  /** What the page asked to have kept: a category, a scroll position, a search. */
  memory?: unknown
}

/**
 * The trail after going from one place to another. Every place is on it once,
 * as it was last seen, so Back always leads somewhere new and never in circles.
 */
export function follow<View extends string>(trail: Place<View>[], from: Place<View>, to: View): Place<View>[] {
  return [...trail.filter((p) => p.view !== from.view && p.view !== to), from]
}

/** The latest place that can still be shown, with what lies before it. */
export function retrace<View extends string>(trail: Place<View>[], exists: (view: View) => boolean): { to: Place<View>; rest: Place<View>[] } | null {
  for (let i = trail.length - 1; i >= 0; i--) if (exists(trail[i].view)) return { to: trail[i], rest: trail.slice(0, i) }
  return null
}
