import { expect, test, vi } from 'vitest'
import type { Account } from '../../ui/src/engine/types'

vi.mock('../../ui/src/store', () => ({ state: { prefs: { clock: '24' } } }))
const { plan } = await import('../../ui/src/format')

const now = new Date(2026, 11, 29, 12).getTime() / 1000
const at = (year: number, month: number, day: number, hour = 18) => new Date(year, month - 1, day, hour).getTime() / 1000
const said = (account: Partial<Account>) => plan({ state: 'active', expires: 0, trial: false, streams: 0, ...account }, now)

test('a plan with time left is calm', () => {
  const far = said({ expires: at(2027, 3, 14) })
  expect(far.text).toMatch(/^Your plan runs until .*2027.*\.$/)
  expect(far.text).not.toMatch(/days/)
  expect(far.urgent).toBe(false)
  expect(said({ expires: at(2027, 1, 10) })).toMatchObject({ urgent: false, text: expect.stringMatching(/, 12 days from now\.$/) })
})

test('the last days stand out, and count calendar days', () => {
  expect(said({ expires: at(2027, 1, 3, 1) })).toMatchObject({ urgent: true, text: expect.stringMatching(/, 5 days from now\.$/) })
  expect(said({ expires: at(2026, 12, 30, 1) })).toMatchObject({ urgent: true, text: expect.stringMatching(/^Your plan ends tomorrow at 01:00\.$/) })
  expect(said({ expires: at(2026, 12, 29, 18), trial: true })).toMatchObject({ urgent: true, text: expect.stringMatching(/^Your trial ends today at 18:00\.$/) })
})

test('an ended or closed account says so', () => {
  expect(said({ expires: at(2026, 12, 29, 11) }).text).toMatch(/^Your plan ended on .*2026.*\.$/)
  expect(said({ state: 'expired' })).toEqual({ text: 'Your plan has ended.', urgent: true })
  expect(said({ state: 'banned', expires: at(2027, 3, 14) })).toEqual({ text: 'Your provider has turned this account off.', urgent: true })
})

test('no end date is not a promise that there is none', () => {
  expect(said({})).toEqual({ text: 'Your provider gives no end date for this plan.', urgent: false })
})
