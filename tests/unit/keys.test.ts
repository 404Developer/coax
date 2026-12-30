import { describe, expect, it, vi } from 'vitest'
import { actionOf, dispatch, HeldKeys, onAction, pressOrHold } from '../../ui/src/nav/keys'

const key = (key: string, keyCode = 0) => ({ key, keyCode, ctrlKey: false, metaKey: false, altKey: false })

describe('remote and keyboard keys', () => {
  it('reads keyboards, Android remotes and LG remotes alike', () => {
    expect(actionOf(key('ArrowLeft', 37), false)).toBe('left')
    expect(actionOf(key('GoBack'), false)).toBe('back')
    expect(actionOf(key('', 461), false)).toBe('back')
    expect(actionOf(key('Unidentified', 403), false)).toBe('red')
    expect(actionOf(key('7'), false)).toBe('digit7')
    expect(actionOf(key('p'), false)).toBe('pip')
    expect(actionOf({ ...key('f'), ctrlKey: true }, false)).toBeNull()
  })

  it('leaves letters and the cursor to a text field, but not Back', () => {
    expect(actionOf(key('g'), true)).toBeNull()
    expect(actionOf(key('Backspace', 8), true)).toBeNull()
    expect(actionOf(key('ArrowLeft', 37), true)).toBeNull()
    expect(actionOf(key('ArrowDown', 40), true)).toBe('down')
    expect(actionOf(key('Escape', 27), true)).toBe('back')
  })

  it('offers a key to the top layer first', () => {
    const seen: string[] = []
    const off = [
      onAction(() => { seen.push('page'); return true }, 0),
      onAction((action) => { seen.push('dialog'); return action === 'back' }, 10),
    ]
    dispatch('back')
    dispatch('ok')
    expect(seen).toEqual(['dialog', 'dialog', 'page'])
    off.forEach((stop) => stop())
    expect(dispatch('ok')).toBe(false)
  })
})

describe('pressing and holding OK', () => {
  const setup = () => {
    const press = vi.fn(), hold = vi.fn()
    return { press, hold, ok: pressOrHold(press, hold) }
  }

  it('plays on a quick press, however late a slow TV delivers it', async () => {
    const { ok, press, hold } = setup()
    ok.down(1000, false)
    await new Promise((done) => setTimeout(done, 700))
    ok.up(1080)
    expect(press).toHaveBeenCalledOnce()
    expect(hold).not.toHaveBeenCalled()
  })

  it('opens details once while the key is still down', () => {
    const { ok, press, hold } = setup()
    ok.down(1000, false)
    for (let at = 1400; at < 2600; at += 50) ok.down(at, true)
    ok.up(2600)
    expect(hold).toHaveBeenCalledOnce()
    expect(press).not.toHaveBeenCalled()
  })

  it('works with remotes that never repeat', () => {
    const { ok, press, hold } = setup()
    ok.down(1000, false)
    ok.up(1900)
    expect([press.mock.calls.length, hold.mock.calls.length]).toEqual([0, 1])
  })

  it('ignores a key that was pressed somewhere else', () => {
    const { ok, press, hold } = setup()
    ok.down(1000, true)
    ok.up(1900)
    ok.down(2000, false)
    ok.cancel()
    ok.up(2050)
    expect([press.mock.calls.length, hold.mock.calls.length]).toEqual([0, 0])
  })
})

describe('held keys', () => {
  it('sees a hold through an Android WebView, which never flags repeats', () => {
    const press = vi.fn(), hold = vi.fn()
    const ok = pressOrHold(press, hold), keys = new HeldKeys()
    for (const at of [1000, 1400, 1450, 1500, 1550, 1600, 1650, 1700]) ok.down(at, keys.down('Enter', at, false))
    keys.up('Enter')
    ok.up(1720)
    expect([press.mock.calls.length, hold.mock.calls.length]).toEqual([0, 1])
  })

  it('counts quick presses one by one', () => {
    const keys = new HeldKeys()
    const flags = [1000, 1120, 1240].map((at) => { const again = keys.down('Enter', at, false); keys.up('Enter'); return again })
    expect(flags).toEqual([false, false, false])
  })

  it('recovers when a release never arrives', () => {
    const keys = new HeldKeys()
    keys.down('Enter', 1000, false)
    expect(keys.down('Enter', 4000, false)).toBe(false)
  })
})
