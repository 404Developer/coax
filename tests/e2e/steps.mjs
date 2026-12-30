// What a person does, in terms of labels and what they can see.
import { sleep, until } from './cdp.mjs'

export const KEY = 'demo-key-123456'
export const has = (page, selector) => page.eval(`!!document.querySelector(${JSON.stringify(selector)})`)
export const text = (page, selector) => page.eval(`(document.querySelector(${JSON.stringify(selector)}) || { innerText: '' }).innerText`)
export const count = (page, selector) => page.eval(`document.querySelectorAll(${JSON.stringify(selector)}).length`)

/** Several keys in quick succession. */
export async function keys(page, list) {
  if (page.keys) return page.keys(list)
  for (const key of list) await page.key(key)
}

export async function press(page, label, within = 'body') {
  await until(`a "${label}" button`, () => page.eval(`(() => {
    const roots = [].slice.call(document.querySelectorAll(${JSON.stringify(within)}))
    const root = roots[roots.length - 1]
    const el = root && [].slice.call(root.querySelectorAll('button')).find((b) => !b.disabled && b.offsetParent && (b.innerText.trim() === ${JSON.stringify(label)} || b.getAttribute('aria-label') === ${JSON.stringify(label)}))
    if (!el) return false
    el.click()
    return true
  })()`))
  await sleep(150)
}

export async function fill(page, label, value) {
  await until(`a "${label}" field`, () => page.eval(`(() => {
    const el = [].slice.call(document.querySelectorAll('input')).find((i) => i.getAttribute('aria-label') === ${JSON.stringify(label)})
    if (!el) return false
    el.value = ${JSON.stringify(value)}
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`))
}

/** The state of a page's own <video>. Safari's engine counts no sound; that it took the track must do. */
export const video = (page, selector) => page.eval(`(() => {
  const v = document.querySelector(${JSON.stringify(`${selector} video, ${selector} canvas`)})
  if (!v) return null
  const q = v.getVideoPlaybackQuality && v.getVideoPlaybackQuality()
  return { time: v.currentTime, width: v.videoWidth, height: v.videoHeight, muted: v.muted, frames: q ? q.totalVideoFrames : 0, sound: v.webkitAudioDecodedByteCount || (v.audioTracks || []).length }
})()`)

/** Every picture of a wall of channels, in order. */
export const walls = (page) => (page.walls ? page.walls() : page.eval(`[].slice.call(document.querySelectorAll('.theatre .tile')).map((t) => {
  const v = t.querySelector('video, canvas')
  return v ? { time: v.currentTime, width: v.videoWidth, muted: v.muted || v.volume === 0 } : { time: 0, width: 0, muted: true }
})`))

/** Listens to a page's own <video> for a while: the loudest it gets, from 0 to 1. */
export async function loudness(page, selector, seconds = 3) {
  await page.eval(`(() => {
    const context = new AudioContext(), ear = context.createAnalyser(), wave = new Float32Array(ear.fftSize)
    context.createMediaElementSource(document.querySelector(${JSON.stringify(`${selector} video`)})).connect(ear)
    ear.connect(context.destination)
    window.loudest = 0
    setInterval(() => { ear.getFloatTimeDomainData(wave); for (const x of wave) if (x > window.loudest) window.loudest = x }, 40)
  })()`)
  await sleep(seconds * 1000)
  return page.eval('window.loudest')
}

/** Waits until decoded frames and the clock both advance, and returns the state. */
export async function moving(page, selector, timeout = 20000) {
  if (page.moving) return page.moving(selector, timeout)
  await until(`a picture in ${selector}`, async () => (await video(page, selector))?.width > 0, timeout)
  const before = await video(page, selector)
  return until(`${selector} to keep playing`, async () => {
    const now = await video(page, selector)
    return now && now.time > before.time + 0.5 && now.frames > before.frames + 8 && now
  }, timeout)
}

export async function firstRun(page) {
  await until('the app', () => has(page, '.intro, .welcome, .shell'), 30000)
  await sleep(300)
  if (await has(page, '.intro')) await page.key('Enter')
  await until('the first screen', () => has(page, '.welcome, .shell'))
}

export async function addHarbour(page, mock, streams = '2') {
  await fill(page, 'Name', 'Harbour TV')
  await fill(page, 'Playlist link', `${mock.url}/harbour/${KEY}/playlist.m3u`)
  await fill(page, 'Guide link', `${mock.url}/harbour/${KEY}/epg.xml`)
  await press(page, streams, '[aria-label="Streams allowed at once"]')
  await press(page, 'Add source')
  await until('Home', () => has(page, '.home .card'), 30000)
  await until('the guide', async () => (await text(page, '.stage__text')).includes(' – '), 15000)
}

/** The demo's second source, beside the first. Settings, Sources is open. */
export async function addLane(page, mock) {
  await press(page, 'Add source', '.settings')
  await press(page, 'Xtream login')
  for (const [label, value] of [['Name', 'Lane'], ['Server address', mock.url], ['Username', 'lane'], ['Password', 'lane-pass-789']]) await fill(page, label, value)
  await press(page, 'Add source', 'form')
  await until('both sources', async () => /Lane[\s\S]*3 channels/.test(await text(page, '.settings')), 20000)
}

/** The sources that can be sent, and whether each is ticked. */
export const ticks = (page) => page.eval(`[].slice.call(document.querySelectorAll('.choose .tick')).map((t) => [t.querySelector('.tick__text').firstChild.textContent, t.getAttribute('aria-checked') === 'true'])`)

/** Ticks these and no others. */
export const tickOnly = (page, names) => page.eval(`[].slice.call(document.querySelectorAll('.choose .tick')).forEach((t) => {
  if ((t.getAttribute('aria-checked') === 'true') !== ${JSON.stringify(names)}.includes(t.querySelector('.tick__text').firstChild.textContent)) t.click()
})`)

export async function focusCard(page, name) {
  await until(`the ${name} card`, () => page.eval(`(() => {
    const card = [].slice.call(document.querySelectorAll('.grid .card')).find((c) => (c.getAttribute('aria-label') || '').indexOf(${JSON.stringify(name)}) === 0)
    if (!card) {
      // The grid only holds nearby cards: page through it.
      const grid = document.querySelector('.grid')
      if (grid) grid.scrollTop = grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 2 ? 0 : grid.scrollTop + grid.clientHeight * 0.8
      return false
    }
    card.focus()
    return true
  })()`))
}

/** Opens a channel by name through the Channels screen, as a remote would. */
export async function openChannel(page, name) {
  if (await has(page, '.theatre')) await press(page, (await has(page, '.problem')) ? 'Keep browsing' : 'Mini player', '.theatre')
  await press(page, 'Channels', '.header')
  await focusCard(page, name)
  await page.key('Enter')
  await until('the player', () => has(page, '.theatre'))
}

/** On TVs the box is a button first; OK opens the keyboard. */
export async function openSearch(page) {
  await press(page, 'Search', '.header')
  await until('the search box', () => page.eval(`/^(Search|Edit Search)$/.test(document.activeElement.getAttribute('aria-label'))`))
  if (await page.eval(`document.activeElement.tagName !== 'INPUT'`)) await page.key('Enter')
  await until('typing', () => page.eval(`document.activeElement.tagName === 'INPUT'`))
}

export async function pointAt(page, selector, index = 0) {
  const [x, y] = await until(selector, () => page.eval(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}]
    if (!el) return null
    const b = el.getBoundingClientRect()
    return [b.left + b.width / 2, b.top + Math.min(60, b.height / 2)]
  })()`))
  await page.mouse('mouseMoved', x - 9, y - 9)
  await page.mouse('mouseMoved', x, y)
}
