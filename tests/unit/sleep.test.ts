import { describe, expect, it } from 'vitest'
import { actionOf } from '../../ui/src/nav/keys'
import { drowsiness } from '../../ui/src/sleep'

const MIN = 60_000

describe('the sleep timer', () => {
  it('does nothing while it is off, however long nobody presses anything', () => {
    expect(drowsiness(0, 0)).toBe('awake')
    expect(drowsiness(24 * 60 * MIN, 0)).toBe('awake')
  })

  it('asks for the last minute, then stops', () => {
    expect(drowsiness(28.9 * MIN, 30)).toBe('awake')
    expect(drowsiness(29 * MIN, 30)).toBe('asking')
    expect(drowsiness(30 * MIN - 1, 30)).toBe('asking')
    expect(drowsiness(30 * MIN, 30)).toBe('asleep')
  })

  it('stops at once when a computer wakes up long after the time was over', () => {
    expect(drowsiness(9 * 60 * MIN, 120)).toBe('asleep')
  })
})

it('knows the last channel key some remotes have', () => {
  expect(actionOf({ key: 'MediaLast', keyCode: 0, ctrlKey: false, metaKey: false, altKey: false }, false)).toBe('last')
})
