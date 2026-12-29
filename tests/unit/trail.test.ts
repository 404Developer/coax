import { describe, expect, it } from 'vitest'
import { follow, retrace, type Place } from '../../ui/src/nav/trail'

/** Walks through places and returns the trail behind the last one. */
const walk = (...views: string[]) => views.slice(1).reduce<Place[]>((trail, to, i) => follow(trail, { view: views[i], memory: i }, to), [])
const names = (trail: Place[]) => trail.map((p) => p.view)

describe('where Back leads', () => {
  it('goes back the way the viewer came', () => {
    const way = retrace(walk('home', 'channels', 'player'), () => true)!
    expect(way.to.view).toBe('channels')
    expect(names(way.rest)).toEqual(['home'])
    expect(retrace([], () => true)).toBeNull()
  })

  it('keeps each place once, as it was last seen', () => {
    const trail = walk('home', 'guide', 'player', 'guide', 'player')
    expect(names(trail)).toEqual(['home', 'guide'])
    expect(trail[1].memory).toBe(3)
    expect(names(walk('home', 'guide', 'channels', 'home'))).toEqual(['guide', 'channels'])
  })

  it('never leads to the place it starts from', () => {
    const steps = ['home', 'guide', 'player', 'guide', 'search', 'player', 'home', 'player', 'guide', 'home']
    for (let n = 2; n <= steps.length; n++) expect(names(walk(...steps.slice(0, n)))).not.toContain(steps[n - 1])
  })

  it('passes over a player with nothing left to show', () => {
    const way = retrace(walk('home', 'player', 'guide'), (view) => view !== 'player')!
    expect(way.to.view).toBe('home')
    expect(way.rest).toEqual([])
  })
})
