// Minimal Chrome DevTools Protocol client. One harness drives every target:
// WebView2 (Windows app), Android System WebView, and old Chromium builds that
// match webOS engines and are too old for current browser-automation packages.
import { writeFileSync } from 'node:fs'

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export async function until(what, check, timeout = 15000, every = 100) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      last = await check()
      if (last) return last
    } catch (error) {
      last = error
    }
    await sleep(every)
  }
  throw new Error(`Timed out waiting for ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`)
}

export async function attach(port, match = () => true) {
  const target = await until(`a page on port ${port}`, async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
    return list.find((t) => t.type === 'page' && match(t))
  }, 30000)
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error('DevTools refused the connection')) })
  let next = 1
  const waiting = new Map()
  const logs = []
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) {
      const { ok, fail } = waiting.get(message.id)
      waiting.delete(message.id)
      message.error ? fail(new Error(message.error.message)) : ok(message.result)
    } else if (message.method === 'Runtime.consoleAPICalled') {
      logs.push(`${message.params.type}: ${message.params.args.map((a) => a.value ?? a.description).join(' ')}`)
    } else if (message.method === 'Runtime.exceptionThrown') {
      const d = message.params.exceptionDetails
      logs.push(`exception: ${d.exception?.description ?? `${d.text} ${d.exception?.value ?? d.exception?.className ?? ''} at ${d.url ?? ''}:${d.lineNumber}:${d.columnNumber}`}`)
    }
  }
  // Without this a scenario whose app has gone would wait for ever.
  const lost = () => new Error('The app closed its connection')
  socket.onclose = () => { for (const { fail } of waiting.values()) fail(lost()); waiting.clear() }
  const send = (method, params = {}) => new Promise((ok, fail) => {
    if (socket.readyState > WebSocket.OPEN) return fail(lost())
    const id = next++
    waiting.set(id, { ok, fail })
    socket.send(JSON.stringify({ id, method, params }))
  })
  await send('Runtime.enable')
  await send('Page.enable')
  const page = {
    send,
    logs,
    async eval(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    },
    async key(key, code = key, keyCode = KEYS[key] ?? 0) {
      const event = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
      await sleep(60)
    },
    /** Keeps OK down long enough to mean it, repeating as a remote does. */
    async hold() {
      const event = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event })
      for (let i = 0; i < 9; i++) { await sleep(100); await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', autoRepeat: true, ...event }) }
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
      await sleep(100)
    },
    async type(text) {
      try {
        await send('Input.insertText', { text })
      } catch {
        // Engines before Chromium 69 only take single characters.
        for (const char of text) await send('Input.dispatchKeyEvent', { type: 'char', text: char })
      }
    },
    async mouse(type, x, y, extra = {}) {
      await send('Input.dispatchMouseEvent', { type, x, y, ...extra })
    },
    async click(x, y) {
      await page.mouse('mouseMoved', x, y)
      await page.mouse('mousePressed', x, y, { button: 'left', clickCount: 1 })
      await page.mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 })
    },
    async shot(file) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(file, Buffer.from(data, 'base64'))
    },
    close: () => socket.close(),
  }
  return page
}

export const KEYS = {
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13, Escape: 27, Backspace: 8, Tab: 9, ' ': 32,
}
