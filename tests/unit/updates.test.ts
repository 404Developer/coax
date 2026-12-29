import { expect, test } from 'vitest'
import { newer } from '../../ui/src/updates'

test('only a higher version counts as an update', () => {
  expect(newer('0.4.0', '0.3.0')).toBe(true)
  expect(newer('0.10.0', '0.9.9')).toBe(true)
  expect(newer('1.0.0', '0.99.99')).toBe(true)
  expect(newer('v0.3.1', '0.3.0')).toBe(true)
  expect(newer('0.3.0', '0.3.0')).toBe(false)
  expect(newer('0.2.9', '0.3.0')).toBe(false)
  expect(newer('0.9.9', '1.0.0')).toBe(false)
})

test('a damaged list offers nothing', () => {
  for (const odd of ['', 'latest', '1.0', '1.0.0-beta', '1.x.0']) expect(newer(odd, '0.3.0')).toBe(false)
})
