// Each scenario gets a fresh app and a fresh provider.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { sleep, until } from './cdp.mjs'
import { TARGETS } from './targets.mjs'
import { addHarbour, addLane, count, fill, firstRun, focusCard, has, keys, KEY, loudness, moving, openChannel, openSearch, pointAt, press, text, tickOnly, ticks, video, walls } from './steps.mjs'

const focusedName = (page) => page.eval(`document.activeElement && document.activeElement.getAttribute('aria-label') || ''`)

/** Lets time pass as the page sees it, without anyone touching it. */
const wait = (page, minutes) => page.eval(`void (() => {
  if (window.later === undefined) { const real = performance.now.bind(performance); window.later = 0; performance.now = () => real() + window.later }
  window.later += ${minutes} * 60000
})()`)

export const scenarios = {
  async 'first run, home and guide'({ page, mock, shot, note, kind }) {
    await firstRun(page)
    await shot('welcome')
    await addHarbour(page, mock)
    await page.key('ArrowUp')
    await page.key('ArrowDown')
    assert.match(await focusedName(page), /\w/, 'arrow keys focus a card')
    await shot('home')
    // Android TV gives the Guide key to its own guide.
    if (kind === 'android') await press(page, 'TV Guide', '.header')
    else await page.key('g')
    await until('guide rows', async () => (await count(page, '.guide__row')) >= 6)
    const now = await text(page, '.guide__details h1')
    await page.key('ArrowRight')
    const next = await text(page, '.guide__details h1')
    assert.notEqual(now, next, 'right moves to the next programme')
    await page.key('ArrowDown')
    assert.match(await text(page, '.guide__details .meta'), /Harbour News/)
    // Times on screen are the viewer's own: compare with the clock here.
    const start = await page.eval(`document.querySelector('.guide__ruler span').innerText`)
    const local = new Date(Math.floor(Date.now() / 1800000) * 1800000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    assert.equal(start.replace(/\s/g, ' ').replace(/^0/, ''), local.replace(/\s/g, ' '), 'guide starts at the current local half hour')
    await shot('guide')
    await page.key('Enter')
    await until('programme details', () => has(page, '.sheet'))
    await shot('details')
    await page.key('Escape')
    await until('details to close', async () => !(await has(page, '.sheet')))
    for (let i = 0; i < 3; i++) await page.key('ArrowLeft')
    await page.key('Escape')
    // Pressing OK on what's on now plays it.
    if (await has(page, '.drawer')) await page.key('Escape')
    await page.key('Enter')
    await until('the player', () => has(page, '.theatre'))
    note(`guide to picture: ${JSON.stringify(await moving(page, '.theatre'))}`)
    assert.match(await text(page, '.osd__channel'), /Harbour News/)
    await shot('player')
    // Some decoders show a few frames and then stop, with the sound carrying on.
    await sleep(4000)
    await moving(page, '.theatre', 3000)
  },

  async 'typing with a remote'({ page, note, kind }) {
    await firstRun(page)
    if (!(await has(page, '.field__handle'))) return note('fields are edited directly here')
    const value = (label) => page.eval(`document.querySelector('input[aria-label="${label}"]').value`)
    const reach = async (key, name) => {
      for (let i = 0; i < 8 && (await focusedName(page)) !== name; i++) await page.key(key)
      assert.equal(await focusedName(page), name)
    }
    const edit = async (typed) => {
      await page.key('Enter')
      await until('typing', () => page.eval(`document.activeElement.tagName === 'INPUT'`))
      await sleep(kind === 'android' ? 1200 : 0)
      await page.type(typed)
    }
    await reach('ArrowDown', 'Edit Name')
    await edit('Den')
    // The first Back belongs to the on-screen keyboard. An arrow then carries on from the field.
    await page.key('Escape')
    await sleep(600)
    await page.key('ArrowDown')
    assert.equal(await focusedName(page), 'Edit Playlist link')
    await edit('http://example.com/list.m3u')
    await page.key('Escape')
    await sleep(600)
    if (kind === 'android') await page.key('Escape')
    assert.equal(await focusedName(page), 'Edit Playlist link', 'Back ended editing and nothing else')
    assert.deepEqual([await value('Name'), await value('Playlist link')], ['Den', 'http://example.com/list.m3u'])
    // Going down into the limits lands on the current one.
    const current = () => page.eval(`document.activeElement.innerText + document.activeElement.getAttribute('aria-checked')`)
    await page.key('ArrowDown'); await page.key('ArrowDown')
    assert.equal(await current(), 'Automatictrue')
    await keys(page, ['ArrowRight', 'ArrowRight', 'Enter', 'ArrowUp', 'ArrowDown'])
    assert.equal(await current(), '2true')
  },

  async 'previews follow the remote and respect the limit'({ page, mock, note, decoders }) {
    if (page.codecs === false) return note('needs video codecs')
    await firstRun(page)
    await addHarbour(page, mock)
    await page.key('ArrowUp')
    await until('quiet', async () => (await mock.stats()).open === 0)
    // Timed by the page: sending a key to a TV can take longer than the wait itself.
    await page.eval(`void addEventListener('keydown', () => { window.pressedAt = performance.now() }, { capture: true, once: true })`)
    await page.key('ArrowDown')
    const started = Date.now()
    await until('a preview', async () => (await mock.stats()).open === 1)
    const waited = await page.eval('performance.now() - window.pressedAt')
    assert.ok(waited > 500, `the preview waits before it connects, not ${waited} ms`)
    const shown = await moving(page, '.stage__video')
    if ('muted' in shown) assert.equal(shown.muted, false, 'previews are heard')
    note(`preview: connected ${Math.round(waited)} ms after the key; ${JSON.stringify(shown)}, ${Date.now() - started} ms after focus`)
    // Moving on closes the old preview; passing quickly opens nothing.
    const before = (await mock.stats()).total
    await keys(page, ['ArrowDown', 'ArrowRight', 'ArrowLeft', 'ArrowDown'])
    await until('the old preview to close', async () => (await mock.stats()).open === 0, 3000)
    await until('one new preview', async () => (await mock.stats()).open === 1)
    assert.equal((await mock.stats()).total, before + 1, 'channels passed on the way were never opened')
    await moving(page, '.stage__video')
    // OK turns the preview into the main player on the same connection.
    await page.key('Enter')
    const main = await moving(page, '.theatre')
    assert.notEqual(main.muted, true)
    assert.equal((await mock.stats()).total, before + 1, 'the preview was promoted without reconnecting')
    // Main plus one preview is the whole allowance.
    await press(page, 'Mini player', '.theatre')
    await moving(page, '.dock')
    await page.key('ArrowDown'); await page.key('ArrowRight')
    if (decoders === 1) {
      await sleep(2500)
      assert.equal((await mock.stats()).peak, 1, 'one decoder, one stream')
      return note('one decoder: previews stop while a channel plays')
    }
    await until('main and preview together', async () => (await mock.stats()).open === 2)
    if (page.moving === undefined) assert.equal((await moving(page, '.stage__video')).muted, true, 'one thing is heard at a time')
    for (const key of ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowDown']) { await page.key(key); await sleep(400) }
    await sleep(1500)
    const end = await mock.stats()
    assert.equal(end.peak, 2, 'never more than two connections')
    assert.equal(end.rejected, 0, 'the source never had to refuse')
    await moving(page, '.dock')
    // Back stops the mini player, and leaving the cards ends the preview.
    await page.key('Escape'); await page.key('Escape')
    await until('everything to close', async () => (await mock.stats()).open === 0, 5000)
  },

  async 'mouse hover previews and switching them off'({ page, mock, shot, note, kind }) {
    if (page.codecs === false) return note('needs video codecs')
    if (kind === 'android') return note('no mouse on Android TV')
    await firstRun(page)
    await addHarbour(page, mock)
    await pointAt(page, '.row .card', 0)
    const hover = await moving(page, '.card.is-over')
    note(`hover: ${JSON.stringify(hover)}`)
    await shot('hover')
    await page.mouse('mouseMoved', 960, 300)
    await until('the preview to stop when the mouse leaves', async () => (await mock.stats()).open === 0, 3000)
    // The corner player's buttons: icons, with their names for the tooltip.
    const names = (sound) => [sound, ...(kind === 'windows' || kind === 'mac' ? ['Picture in picture'] : []), 'Stop']
    await openChannel(page, 'Harbour News')
    await moving(page, '.theatre')
    await press(page, 'Mini player', '.theatre')
    await moving(page, '.dock')
    await page.mouse('mouseMoved', 900, 300); await page.mouse('mouseMoved', 960, 340)
    const corner = () => page.eval(`[].slice.call(document.querySelectorAll('.dock__bar button')).map((b) => { const r = b.getBoundingClientRect(); return { name: b.title, said: b.getAttribute('aria-label'), words: b.innerText.trim(), icon: !!b.querySelector('svg'), x: r.left + r.width / 2, y: r.top + r.height / 2 } })`)
    const clickOn = async (name) => { const b = (await corner()).find((x) => x.name === name); assert.ok(b, `a "${name}" button`); await page.click(b.x, b.y); await sleep(300) }
    await until('the corner buttons', async () => (await corner()).length === names('Mute').length)
    for (const b of await corner()) assert.ok(b.icon && !b.words && b.name && b.name === b.said, JSON.stringify(b))
    await shot('corner')
    await clickOn('Mute')
    assert.deepEqual((await corner()).map((b) => b.name), names('Unmute'))
    await shot('corner-muted')
    await clickOn('Unmute')
    assert.deepEqual((await corner()).map((b) => b.name), names('Mute'))
    await clickOn('Stop')
    await until('the corner to close', async () => !(await has(page, '.dock')) && (await mock.stats()).open === 0, 5000)
    await press(page, 'Settings', '.header')
    await press(page, 'Viewing', '.side')
    await page.eval(`document.querySelector('.settings [role=switch]').click()`)
    await sleep(300)
    await press(page, 'Home', '.header')
    const { total } = await mock.stats()
    await pointAt(page, '.row .card', 0)
    await sleep(2500)
    assert.equal((await mock.stats()).total, total, 'previews off means no connections')
  },

  async 'long titles stay below the header'({ page, mock, shot, kind }) {
    await firstRun(page)
    await mock.control('control?provider=harbour&long=1')
    await addHarbour(page, mock)
    const gap = () => page.eval(`document.querySelector('.stage__text').getBoundingClientRect().top - document.querySelector('.pills').getBoundingClientRect().bottom`)
    for (const way of ['mouse', 'keys']) {
      if (way === 'keys') { await page.key('ArrowUp'); await page.key('ArrowDown') }
      else if (kind === 'android') continue
      else { await page.mouse('mouseMoved', 900, 300); await page.mouse('mouseMoved', 960, 340) }
      await sleep(400)
      assert.equal(await page.eval('document.body.dataset.modality'), way === 'keys' ? 'keys' : 'pointer')
      assert.match(await text(page, '.stage h1'), /Lighthouse Keeper/)
      assert.ok(await gap() > 0, `with ${way}, the channel name is under the header`)
      await shot(way)
    }
  },

  async 'back to the guide from the player'({ page, mock, shot }) {
    await firstRun(page)
    await addHarbour(page, mock)
    // The way back is there when a channel fails, and what is behind stays out of reach.
    await openChannel(page, 'Check: missing channel')
    await until('the problem', () => has(page, '.problem'), 20000)
    await sleep(200)
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowUp']) {
      await page.key(key)
      assert.ok(await page.eval(`!!document.activeElement.closest('.problem')`), 'focus stays on the message')
    }
    await press(page, 'TV guide', '.problem')
    await until('the unlisted channel', async () => /missing channel/.test(await text(page, '.guide__details .meta')))
    assert.equal(await has(page, '.dock'), false, 'nothing is left in the corner')
    if (page.codecs === false) return
    await openChannel(page, 'Northline Extra')
    // Along the row of controls.
    await until('the guide button', async () => { await page.key('ArrowRight'); return (await focusedName(page)) === 'TV guide' })
    await shot('player')
    await page.key('Enter')
    await until('the guide', () => has(page, '.guide'))
    await until('the channel being watched', async () => /Northline Extra/.test(await text(page, '.guide__details .meta')))
    assert.ok(await has(page, '.dock'), 'the channel carries on in the corner')
    await shot('guide')
  },

  async 'several channels at once'({ page, mock, shot, note, together, kind }) {
    if (page.codecs === false) return note('needs video codecs')
    await firstRun(page)
    if (together === 1) {
      await addHarbour(page, mock)
      assert.equal(await has(page, '.header [aria-label="Multiview"]'), false)
      return note('one decoder: multiview is not offered')
    }
    await addHarbour(page, mock)
    const pick = (name) => until(`${name} in the picker`, () => page.eval(`(() => {
      const card = [].slice.call(document.querySelectorAll('.picker .card')).find((c) => (c.getAttribute('aria-label') || '').indexOf(${JSON.stringify(name)}) === 0)
      if (card) card.focus()
      return !!card
    })()`)).then(() => page.key('Enter'))
    const chosen = () => count(page, '.chip')
    // The source's own limit holds, and says so.
    await press(page, 'Multiview', '.header')
    await pick('Meridian One'); await pick('Harbour News'); await pick('Cinema Lane')
    await until('two chosen', async () => (await chosen()) === 2)
    assert.match(await text(page, '.toast'), /(Harbour TV allows 2 streams|This device can show 2 channels) at once/)
    await press(page, 'Cancel', '.picker')
    assert.equal((await mock.stats()).open, 0, 'choosing opens nothing')
    // With a bigger plan, as many as the device can show.
    await mock.control('control?provider=harbour&limit=8')
    await press(page, 'Settings', '.header'); await press(page, 'Sources', '.side')
    await press(page, 'Edit'); await press(page, '8', '[aria-label="Streams allowed at once"]'); await press(page, 'Save changes')
    await sleep(500)
    const names = ['Meridian One', 'Harbour News', 'Cinema Lane', 'Northline Sport', 'Little Acorns', 'Retro Reel', 'Northline Extra', 'Tideway 24']
    await press(page, 'Multiview', '.header')
    const most = Number(/up to (\d)/.exec(await text(page, '.picker__title'))[1])
    note(`${most} channels at once`)
    for (const name of names.slice(0, most)) await pick(name)
    await until('all chosen', async () => (await chosen()) === most)
    await shot('picker')
    await press(page, `Watch ${most} together`, '.picker')
    await until('every tile', async () => (await count(page, '.theatre .tile')) === most)
    const all = () => walls(page)
    await until('every channel to play', async () => { const v = await all(); return v.length === most && v.every((x) => x.width > 0 && x.time > 1) }, 60000)
    const before = await all()
    await sleep(4000)
    const after = await all()
    after.forEach((v, i) => assert.ok(v.time > before[i].time + 2, `channel ${i + 1} keeps playing (${before[i].time} to ${v.time})`))
    if (page.walls) for (let i = 1; i <= most; i++) await moving(page, `.theatre .tile:nth-child(${i})`)
    const heard = async () => (await all()).map((v, i) => (v.muted ? 0 : i + 1)).filter(Boolean)
    assert.deepEqual(await heard(), [1], 'only the first is heard')
    const ring = () => page.eval(`[].slice.call(document.querySelectorAll('.theatre .tile')).findIndex((t) => t.classList.contains('is-front')) + 1`)
    assert.equal(await ring(), 1)
    await shot('wall')
    // The ring moves, and the sound goes with it.
    await page.key('ArrowRight')
    assert.equal(await ring(), 2)
    await until('sound to follow', async () => (await heard()).join() === '2')
    if (kind === 'webos') {
      // The TV's own player does one channel; Coax decodes the other, sound included.
      assert.deepEqual([await count(page, '.theatre .tile video'), await count(page, '.theatre .tile canvas')], [1, 1])
      await page.eval(`(() => { const { start } = AudioBufferSourceNode.prototype; window.laid = { seconds: 0, loud: 0 }; AudioBufferSourceNode.prototype.start = function (at) { laid.seconds += this.buffer.duration; laid.loud = Math.max(laid.loud, ...this.buffer.getChannelData(0)); return start.call(this, at) } })()`)
      await sleep(3000)
      const laid = await page.eval('window.laid')
      assert.ok(laid.seconds > 2.5 && laid.seconds < 4 && laid.loud > 0.001, `its sound is played: ${JSON.stringify(laid)}`)
    }
    await sleep(400)
    await shot('controls')
    if (kind !== 'android') {
      const at = await page.eval(`(() => { const b = document.querySelectorAll('.theatre .tile')[0].getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
      await page.click(...at)
      await until('sound to follow a click', async () => (await heard()).join() === '1')
      assert.equal(await ring(), 1)
      await page.key('ArrowRight')
    }
    // OK enlarges it without reconnecting; Back brings the others back.
    const { total } = await mock.stats()
    await page.key('Enter')
    await until('one large picture', () => page.eval(`(() => { const b = document.querySelector('.theatre .tile.is-front').getBoundingClientRect(); return b.width > innerWidth * 0.9 && !!document.querySelector('.osd') })()`))
    await sleep(800)
    await shot('enlarged')
    await page.key('Escape')
    await until('all of them again', () => has(page, '.wall--many'))
    assert.equal((await mock.stats()).total, total, 'nothing had to reconnect')
    if (kind === 'webos') {
      // The channel Coax decodes goes on while the other one covers it.
      await page.key('ArrowLeft')
      await page.key('Enter')
      await sleep(1000)
      const hidden = await video(page, '.theatre .tile:nth-child(2)')
      await sleep(5000)
      const later = await video(page, '.theatre .tile:nth-child(2)')
      note(`out of sight: ${later.frames - hidden.frames} pictures in 5 s`)
      assert.ok(later.frames > hidden.frames + 20 && later.time > hidden.time + 4, 'it goes on out of sight')
      await page.key('Escape')
      await until('both again', () => has(page, '.wall--many'))
      await page.key('ArrowRight')
      assert.equal((await mock.stats()).total, total, 'and it never reconnected')
    }
    // Browsing keeps them all in the corner.
    await page.key('ArrowDown'); await page.key('ArrowDown'); await page.key('ArrowDown')
    await press(page, 'TV guide', '.wallbar')
    await until('the corner', async () => (await count(page, '.dock .tile')) === most)
    await shot('corner')
    await page.eval(`document.querySelector('.dock__video').click()`)
    await until('the wall again', () => has(page, '.wallbar'))
    await press(page, 'Remove', '.wallbar')
    await until('one fewer', async () => (await mock.stats()).open === most - 1)
    assert.equal((await heard()).length, 1, 'another channel takes over the sound')
    const end = await mock.stats()
    assert.equal(end.rejected, 0)
    assert.equal(end.peak, most, 'one connection for each channel')
    await page.key('Escape'); await page.key('Escape')
    await until('the corner after Back', () => has(page, '.dock'))
    await page.eval(`(() => { const b = [].slice.call(document.querySelectorAll('.dock button')).find((x) => x.getAttribute('aria-label') === 'Stop'); if (b) b.click() })()`)
    // Back retraces the pages first, and stops them at the end of the way.
    for (let i = 0; i < 6 && (await has(page, '.dock')); i++) { await page.key('Escape'); await sleep(400) }
    assert.equal(await has(page, '.dock'), false)
    // The card Back returned to starts its preview; leaving the cards ends that too.
    await page.key('Escape')
    await until('everything to close', async () => (await mock.stats()).open === 0, 8000)
  },

  async 'picture in picture'({ page, mock, shot, note, kind }) {
    if (page.codecs === false) return note('needs video codecs')
    await firstRun(page)
    await addHarbour(page, mock)
    await openChannel(page, 'Harbour News')
    await moving(page, '.theatre')
    if (kind !== 'windows' && kind !== 'mac') {
      await page.key('p')
      assert.equal(await has(page, '[aria-label="Picture in picture"], .pip'), false)
      return note('only a computer has it')
    }
    if (kind === 'windows') await page.send('Emulation.clearDeviceMetricsOverride')
    await sleep(500)
    const room = () => page.eval('[innerWidth, innerHeight]')
    const [big, was] = [await room(), await page.window()]
    assert.equal(was.onTop, false)
    const { total } = await mock.stats()
    const small = () => until('the small window', async () => (await has(page, '.pip')) && (await room())[0] < 600)
    const full = () => until('the full window', async () => !(await has(page, '.pip')) && String(await room()) === String(big))
    await press(page, 'Picture in picture', '.theatre')
    await small()
    assert.deepEqual(await room(), [480, 270])
    const now = await page.window()
    assert.equal(now.onTop, true, 'above the other windows')
    assert.notEqual(now.bare, false, "no buttons of the system's over the picture")
    const screen = await page.eval('[screen.availLeft + screen.availWidth, screen.availTop + screen.availHeight, devicePixelRatio]')
    // Windows counts in its own pixels, a Mac in points.
    const unit = kind === 'windows' ? screen[2] : 1
    const gaps = [screen[0] - (now.left + now.width) / unit, screen[1] - (now.top + now.height) / unit]
    note(`${gaps.map(Math.round).join(' and ')} from the corner of the screen`)
    assert.ok(gaps.every((gap) => gap >= 0 && gap < 60), `in the corner of the screen, clear of the taskbar: ${JSON.stringify([now, screen])}`)
    await moving(page, '.pip')
    assert.equal((await mock.stats()).total, total, 'nothing reconnected')
    // The controls are there when the mouse is, and leave the picture alone otherwise.
    const shown = () => page.eval(`getComputedStyle(document.querySelector('.pip__top')).opacity`)
    await until('the controls to go', async () => (await shown()) === '0')
    await shot('small')
    const point = async () => { await page.mouse('mouseMoved', 200, 120); await page.mouse('mouseMoved', 240, 130) }
    await point()
    await until('the controls', async () => (await shown()) === '1')
    await shot('controls')
    const tool = async (label) => {
      const [x, y] = await page.eval(`(() => { const b = document.querySelector('.pip [aria-label="${label}"]').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
      await page.click(x, y)
    }
    await tool('Mute')
    await until('silence', async () => (await video(page, '.pip')).muted)
    await tool('Unmute')
    await until('sound', async () => !(await video(page, '.pip')).muted)
    await tool('Pause')
    await until('a pause', () => has(page, '.pip [aria-label="Play"]'))
    await tool('Play')
    // Another channel, by mouse and by key, in the same small window.
    const name = await text(page, '.pip__top span')
    await tool('Next channel')
    await until('another channel', async () => (await text(page, '.pip__top span')) !== name)
    await moving(page, '.pip')
    assert.deepEqual(await room(), [480, 270])
    await page.key('PageUp')
    await until('the first channel', async () => (await text(page, '.pip__top span')) === name)
    await moving(page, '.pip')
    // Back to the player as it was, in the window as it was.
    await tool('Back to Coax')
    await full()
    assert.deepEqual(await page.window(), was)
    await moving(page, '.theatre')
    // From the corner player, and by key.
    await press(page, 'Mini player', '.theatre')
    await until('the corner', () => has(page, '.dock'))
    const spot = await page.eval(`document.querySelector('.grid').scrollTop`)
    await page.key('p')
    await small()
    await moving(page, '.pip')
    await page.key('Escape')
    await full()
    assert.ok(await has(page, '.dock'), 'the corner player again')
    assert.equal(await page.eval(`document.querySelector('.grid').scrollTop`), spot)
    await moving(page, '.dock')
    // Stopping it gives the stream back and leaves Coax out of the way, ready to be opened at its old size.
    await page.key('p')
    await small()
    assert.equal((await page.window()).onTop, true)
    await point()
    await tool('Stop')
    await until('it to go', async () => !(await has(page, '.pip, .dock, .theatre')))
    await until('the stream to close', async () => (await mock.stats()).open === 0)
    const left = await until('Coax to step aside', async () => { const w = await page.window(); return w.away && w })
    assert.equal(left.onTop, false)
  },

  async 'the window has its own title bar'({ page, mock, shot, note, kind }) {
    if (kind !== 'windows' && kind !== 'mac') return note('only a desktop window has one')
    await firstRun(page)
    await addHarbour(page, mock)
    if (kind === 'mac') {
      // The system draws its three buttons over the left end; full screen would take over the whole display.
      assert.deepEqual(await page.eval(`(() => { const bar = document.querySelector('#bar').getBoundingClientRect(), mark = document.querySelector('#bar img').getBoundingClientRect(); return [bar.height, document.querySelector('#app').getBoundingClientRect().top, document.querySelectorAll('#bar button').length, mark.left >= 72] })()`), [36, 36, 0, true])
      assert.ok(await page.eval(`document.elementFromPoint(innerWidth / 2, 18).hasAttribute('data-tauri-drag-region')`), 'the bar moves the window')
      const buttons = await page.buttons()
      note(`the system's buttons: ${JSON.stringify(buttons)}`)
      const mark = await page.eval(`document.querySelector('#bar img').getBoundingClientRect().left`)
      assert.equal(buttons.length, 3)
      for (const [left, right, middle] of buttons) assert.ok(left >= 8 && right <= mark - 6 && Math.abs(middle - 18) <= 1.5, 'in line with the bar and clear of the name')
      return shot('window')
    }
    // The window's real size, not the fixed one other tests use.
    await page.send('Emulation.clearDeviceMetricsOverride')
    await sleep(500)
    const box = (selector) => page.eval(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, height: b.height, width: b.width } })()`)
    const [bar, app] = [await box('#bar'), await box('#app')]
    assert.equal(bar.height, 36)
    assert.equal(app.top, bar.bottom, 'the page starts below the bar')
    const inner = await page.eval('[innerWidth, innerHeight, outerWidth, outerHeight]')
    assert.ok(inner[3] - inner[1] < 20, `no system title bar as well: ${inner}`)
    // What a mouse would find there, not just what the page contains.
    for (const [label, fromRight] of [['Close', 23], ['Maximise', 69], ['Minimise', 115]]) {
      const found = await page.eval(`(() => { const el = document.elementFromPoint(innerWidth - ${fromRight}, 18); const b = el && el.closest('button'); const g = b && b.querySelector('svg').getBoundingClientRect(); return b && [b.getAttribute('aria-label'), b.offsetWidth, b.offsetHeight, g.width] })()`)
      assert.deepEqual(found, [label, 46, 36, 10])
    }
    assert.ok(await page.eval(`document.elementFromPoint(innerWidth / 2, 18).hasAttribute('data-tauri-drag-region')`), 'the rest of the bar moves the window')
    await shot('window')
    const width = inner[0]
    await press(page, 'Maximise', '#bar')
    await until('the window to grow', () => page.eval(`innerWidth > ${width}`))
    assert.equal(await page.eval(`!!document.activeElement.closest('#bar')`), false, 'the bar never takes the focus')
    await shot('maximised')
    await press(page, 'Restore', '#bar')
    await until('the old size', () => page.eval(`innerWidth === ${width}`))
    await openChannel(page, 'Harbour News')
    await moving(page, '.theatre')
    assert.match(await text(page, '#bar'), /Harbour News/)
    await page.key('f')
    await until('full screen', () => page.eval(`document.documentElement.classList.contains('is-full')`))
    await sleep(500)
    assert.equal((await box('#bar')).height, 0)
    assert.equal((await box('.theatre')).height, await page.eval('innerHeight'), 'video has the whole screen')
    await shot('full-screen')
    await page.key('f')
    await until('the bar again', async () => (await box('#bar')).height === 36)
  },

  async 'formats'({ page, mock, note, kind }) {
    if (page.codecs === false) return note('needs video codecs')
    await firstRun(page)
    await addHarbour(page, mock)
    const outcome = {}
    for (const name of ['Dolby Digital audio', 'HEVC video', 'MPEG-2 video', 'HLS']) {
      await openChannel(page, `Check: ${name}`)
      try {
        if (kind === 'android') {
          await until('a result', async () => (await has(page, '.problem')) || (await page.eval(`Object.values(window.__players).some((p) => p.playing)`)), 30000)
        } else await until('a result', async () => (await has(page, '.problem')) || /Sound only/.test(await text(page, '.theatre__wait')) || (await video(page, '.theatre'))?.width > 0, 30000)
        if (await has(page, '.problem')) outcome[name] = `refused: ${await text(page, '.problem p')}`
        else if (/Sound only/.test(await text(page, '.theatre__wait'))) outcome[name] = `refused: ${await text(page, '.theatre__wait')}`
        else {
          const v = await moving(page, '.theatre', 25000)
          outcome[name] = `plays${v.height ? ` ${v.width}x${v.height}` : ''}${v.sound ? ' with sound' : ', no sound decoded'} [${(await text(page, '.osd__tags')).replace(/\s+/g, ' ')}]`
        }
      } catch (error) {
        outcome[name] = `FAILED ${error.message}`
      }
      note(`${name}: ${outcome[name]}`)
    }
    // Only the desktop apps convert; elsewhere an unsupported format must say so.
    for (const result of Object.values(outcome)) assert.match(result, /^plays|^refused: .*(format|picture)/)
    if (kind === 'windows' || kind === 'mac') for (const [name, result] of Object.entries(outcome)) assert.match(result, /^plays.*with sound/, name)
    else assert.match(outcome.HLS, /^plays/)
    assert.equal((await mock.stats()).rejected, 0)
  },

  async 'a source whose stream arrives in a state'({ page, mock, note, kind }) {
    if (page.codecs === false) return note('needs video codecs')
    await firstRun(page)
    await addHarbour(page, mock)
    // Apple's decoder gives up on a damaged picture, so a Mac gets the clocks first and the lost bytes after.
    await mock.control(`control?provider=harbour&spoil${kind === 'mac' ? '=clocks' : ''}`)
    const asked = Date.now()
    await openChannel(page, 'Meridian One')
    await moving(page, '.theatre', 7000)
    note(`playing after ${((Date.now() - asked) / 1000).toFixed(1)} s`)
    // Long enough for the clocks to part twice more and bytes to go missing four times.
    if (kind === 'android') {
      // The player's own clock isn't on the page, but it says when it had to wait.
      await sleep(17000)
      const [player] = await page.eval(`Object.values(window.__players)`)
      note(`${player.stats.repairs} repairs, ${player.stats.dropped} of ${player.stats.pictures} pictures left out`)
      assert.ok(player.stats.repairs >= 3 && player.stats.pictures > 350)
      assert.equal((await mock.stats()).total, 1, 'without asking the source again')
      assert.equal(await has(page, '.theatre__wait'), false)
      return void (await moving(page, '.theatre', 7000))
    }
    const from = (await video(page, '.theatre')).time
    const began = Date.now()
    await sleep(17000)
    const played = (await video(page, '.theatre')).time - from
    const passed = (Date.now() - began) / 1000
    note(`played ${played.toFixed(1)} s in ${passed.toFixed(1)} s`)
    assert.ok(played > passed - 2, 'it keeps playing')
    assert.doesNotMatch(await text(page, '.osd__tags'), /onverted/)
    assert.equal((await mock.stats()).total, 1, 'without asking the source again')
    // Safari's engine doesn't let a page listen to a stream.
    if (kind !== 'mac') {
      const loudest = await loudness(page, '.theatre')
      note(`sound up to ${loudest.toFixed(3)}`)
      assert.ok(loudest > 0.005, 'its sound is heard')
      return
    }
    await mock.control('control?provider=harbour&spoil=bytes')
    await openChannel(page, 'Harbour News')
    await moving(page, '.theatre', 7000)
    await until('a new connection after a damaged picture', async () => (await mock.stats()).total > 2, 15000)
    await moving(page, '.theatre', 7000)
    assert.doesNotMatch(await text(page, '.osd__tags'), /onverted/)
  },

  async 'a source that breaks off'({ page, mock, shot, note, kind }) {
    if (page.codecs === false) return note('needs video codecs')
    await firstRun(page)
    await addHarbour(page, mock)
    await press(page, 'Settings', '.header')
    await press(page, 'Viewing')
    const info = (then) => page.eval(`[...document.querySelectorAll('[role=switch]')].find((e) => /Playback information/.test(e.innerText))?.${then}`)
    await until('the setting, off to begin with', async () => (await info(`getAttribute('aria-checked')`)) === 'false')
    await info('click()')
    await until('the setting', async () => (await info(`getAttribute('aria-checked')`)) === 'true')
    await shot('setting')
    await openChannel(page, 'Meridian One')
    await moving(page, '.theatre')
    const player = kind === 'android' ? `Object.keys(window.__players).join()` : `(window.__kept ??= document.querySelector('.theatre .tile__video :first-child')) === document.querySelector('.theatre .tile__video :first-child')`
    const same = await page.eval(player)
    const stats = () => mock.stats()
    const control = (what) => mock.control(`control?provider=harbour&${what}`)
    const facts = async () => (await text(page, '.facts')).replace(/\s+/g, ' ')
    await until('the figures', async () => /Picture 1280 × 720, 2\d a second/.test(await facts()), 10000)
    await sleep(2000)

    // A short break is dealt with below the player, which goes on with what it has.
    let began = Date.now()
    await control('cut')
    await until('the source to be joined again', async () => (await stats()).total === 2, 6000)
    note(`joined again after ${((Date.now() - began) / 1000).toFixed(1)} s`)
    await moving(page, '.theatre', 7000)
    assert.equal(await page.eval(player), same, 'by the same player')
    await until('the count', async () => /Reconnected Once/.test(await facts()), 5000)
    note(await facts())
    await shot('figures')
    assert.doesNotMatch(await text(page, 'body'), new RegExp(`${KEY}|127\\.0\\.0\\.1`))

    // One that stays connected but sends nothing.
    began = Date.now()
    await control('cut=quiet')
    await until('a quiet source to be left for a new connection', async () => (await stats()).total === 3, 18000)
    note(`left a quiet source after ${((Date.now() - began) / 1000).toFixed(1)} s`)
    await moving(page, '.theatre', 7000)
    assert.equal(await page.eval(player), same, 'by the same player')
    assert.equal((await stats()).peak, 1, 'never two connections')

    // Gone for longer: the last picture stays, and Coax keeps trying.
    await control('cut&down=99')
    await until('it to say so', async () => /Reconnecting/.test(await text(page, '.theatre__wait')), 25000)
    if (kind !== 'android') {
      const still = await page.eval(`(() => {
        const from = document.querySelector('.theatre .media--still, .theatre .tile__video > canvas')
        if (!from) return null
        const c = Object.assign(document.createElement('canvas'), { width: 64, height: 36 }).getContext('2d')
        c.drawImage(from, 0, 0, 64, 36)
        return c.getImageData(0, 0, 64, 36).data.reduce((a, b) => a + b, 0) / (64 * 36 * 4)
      })()`)
      note(`a held picture of brightness ${still?.toFixed(0)}`)
      assert.ok(still > 70, 'the last picture is still up')
    }
    await shot('held')
    await control('down=0')
    await moving(page, '.theatre', 25000)
    await until('the held picture to go', async () => !(await has(page, '.media--still')) && !(await has(page, '.theatre__wait')), 5000)

    // The usual link stays dead, but the other form of it works.
    await control('cut&down=99&spare')
    began = Date.now()
    await until('the other link', async () => kind === 'android' ? page.eval(`Object.values(window.__players).some((p) => p.playing)`).then(async (on) => on && (await stats()).open === 0 && !(await has(page, '.theatre__wait')) && Date.now() - began > 9000) : (await stats()).open === 0 && !(await has(page, '.theatre__wait')) && (await video(page, '.theatre'))?.width > 0 && Date.now() - began > 9000, 45000)
    note(`on the other link after ${((Date.now() - began) / 1000).toFixed(1)} s`)
    await moving(page, '.theatre', 7000)
    assert.equal((await stats()).peak, 1, 'never two connections')
  },

  async 'an interlaced channel'({ page, mock, shot, note, kind }) {
    if (kind !== 'windows' && kind !== 'mac') return note("the TV's own player deals with these")
    await firstRun(page)
    await addHarbour(page, mock)
    // Lets the test read back what was drawn.
    await page.eval(`(() => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, options) { return real.call(this, kind, kind === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options) } })()`)
    await openChannel(page, 'Meridian One')
    await moving(page, '.theatre')
    await sleep(1500)
    assert.equal(await has(page, '.theatre canvas'), false, 'whole pictures are left alone')
    await openChannel(page, 'Check: interlaced picture')
    await moving(page, '.theatre')
    await until('the picture to be smoothed', () => has(page, '.theatre canvas:not([hidden])'), 8000)
    await sleep(1000)
    /** How much lines stick out from both of their neighbours: the comb, and hardly anything else. */
    const comb = `(from) => {
      const c = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 }).getContext('2d')
      c.drawImage(from, 0, 0)
      const { data } = c.getImageData(480, 200, 960, 600)
      let sum = 0
      for (let y = 1; y < 599; y++) for (let x = 0; x < 960; x++) {
        const at = (y * 960 + x) * 4 + 1, up = data[at] - data[at - 3840], down = data[at] - data[at + 3840]
        if (up * down > 0) sum += Math.min(Math.abs(up), Math.abs(down))
      }
      return sum / 960 / 598
    }`
    const [sent, drawn] = await page.eval(`(() => { const comb = ${comb}; return [comb(document.querySelector('.theatre video')), comb(document.querySelector('.theatre canvas'))] })()`)
    note(`comb ${sent.toFixed(2)} as sent, ${drawn.toFixed(2)} as drawn`)
    assert.ok(sent > 1 && drawn < sent / 3)
    // Both halves of each picture are shown, one after the other.
    const rate = await page.eval(`new Promise((done) => {
      const from = document.querySelector('.theatre canvas'), c = Object.assign(document.createElement('canvas'), { width: 64, height: 36 }).getContext('2d', { willReadFrequently: true })
      let last = '', changes = 0
      const until = performance.now() + 2000
      const look = () => {
        c.drawImage(from, 0, 0, 64, 36)
        const now = c.getImageData(0, 0, 64, 36).data.join()
        if (now !== last) changes++
        last = now
        performance.now() < until ? setTimeout(look, 5) : done(changes / 2)
      }
      look()
    })`)
    note(`${rate} different pictures a second`)
    assert.ok(rate > 38, 'motion is twice as smooth as the 25 pictures it is sent as')
    await shot('smoothed')
    await press(page, 'Mini player', '.theatre')
    await until('no smoothing in the small picture', async () => !(await has(page, '.dock canvas:not([hidden])')), 5000)
    await moving(page, '.dock__video')
  },

  async 'conversion on a PC without HEVC or Dolby'({ page, mock, shot, note, kind }) {
    if (kind !== 'windows' && kind !== 'mac') return note('only the desktop apps convert')
    await firstRun(page)
    await addHarbour(page, mock)
    await page.eval(`(() => { const real = MediaSource.isTypeSupported; MediaSource.isTypeSupported = (t) => !/hvc1|hev1|ac-3|ec-3/.test(t) && real.call(MediaSource, t) })()`)
    for (const [name, label] of [['Dolby Digital audio', /Sound converted/], ['HEVC video', /Converted for this (PC|Mac)/]]) {
      await openChannel(page, `Check: ${name}`)
      const v = await moving(page, '.theatre', 25000)
      assert.match(await text(page, '.osd__tags'), label)
      assert.ok(v.sound > 0)
      note(`${name}: ${v.width}x${v.height}, ${(await text(page, '.osd__tags')).replace(/\s+/g, ' ')}`)
      assert.equal((await mock.stats()).open, 1)
      assert.equal(await has(page, '.osd__why'), false, 'the reason stays out of the way until asked for')
    }
    // Asked for, the player also says why, for the channel that is on.
    await press(page, 'Mini player', '.theatre')
    await press(page, 'Settings', '.header')
    await press(page, 'Viewing')
    const explain = (then) => page.eval(`[...document.querySelectorAll('[role=switch]')].find((e) => /Explain conversions/.test(e.innerText))?.${then}`)
    const explains = () => explain(`getAttribute('aria-checked')`)
    await until('the setting, off to begin with', async () => (await explains()) === 'false')
    await explain('click()')
    await until('the setting', async () => (await explains()) === 'true')
    await shot('setting')
    await openChannel(page, 'Check: HEVC video')
    await moving(page, '.theatre', 25000)
    await until('the reason', async () => /This (PC|Mac) can’t play HEVC video\. Converted to H\.264 video \(\w+\)\./.test(await text(page, '.osd__why')))
    assert.match(await text(page, '.osd__tags'), /Converted for this (PC|Mac)/)
    note(await text(page, '.osd__why'))
    await shot('reason')
    await page.key('MediaStop')
    await until('the source to be released', async () => (await mock.stats()).open === 0, 5000)
  },

  async 'stream errors'({ page, mock, shot, note }) {
    if (page.codecs === false) return note('needs video codecs')
    await firstRun(page)
    await addHarbour(page, mock)
    await openChannel(page, 'Check: missing channel')
    await until('a clear message', () => has(page, '.problem'), 20000)
    assert.match(await text(page, '.problem p'), /isn't available|format/)
    assert.doesNotMatch(await text(page, 'body'), new RegExp(KEY))
    await shot('missing')
    // One that is down altogether says so itself, for channels and for the playlist.
    await mock.control('control?provider=harbour&upkeep')
    await openChannel(page, 'Meridian One')
    await until('the reason', async () => /down for maintenance/.test(await text(page, '.problem p').catch(() => '')), 40000)
    await shot('maintenance')
    await page.key('Escape')
    await press(page, 'Settings', '.header')
    await press(page, 'Refresh now', '.source')
    await until('the reason there', async () => /Channels: The source is down for maintenance[\s\S]*last good list/.test(await text(page, '.source')), 15000)
    await mock.control('control?provider=harbour')
    // A stream that dies is reconnected without the viewer doing anything.
    await openChannel(page, 'Check: drops after 6 seconds')
    await moving(page, '.theatre')
    const { total } = await mock.stats()
    await until('a reconnection', async () => (await mock.stats()).total > total, 20000)
    await moving(page, '.theatre')
    assert.equal((await mock.stats()).peak, 1, 'the dead connection was given back first')
  },

  async 'leaving the app and coming back'({ page, mock, note, app }) {
    if (page.codecs === false) return note('needs video codecs')
    if (!app.leave) return note('only TV apps are put aside like this')
    await firstRun(page)
    await addHarbour(page, mock)
    await openChannel(page, 'Meridian One')
    await moving(page, '.theatre')
    await app.leave(page)
    await until('the stream to be given back', async () => (await mock.stats()).open === 0, 8000)
    await sleep(1500)
    await app.comeBack(page)
    await until('the channel to return', async () => (await mock.stats()).open === 1, 10000)
    await moving(page, '.theatre')
  },

  async 'other devices on the account'({ page, mock, shot, note, decoders }) {
    if (page.codecs === false) return note('needs video codecs')
    await firstRun(page)
    await addHarbour(page, mock)
    if (decoders === 1) note('one decoder: no previews beside a channel')
    else {
      await mock.control('control?provider=harbour&elsewhere=1')
      await openChannel(page, 'Meridian One')
      await moving(page, '.theatre')
      await press(page, 'Mini player', '.theatre')
      await press(page, 'Home', '.header')
      await page.key('ArrowDown'); await page.key('ArrowDown')
      await until('a note about the other device', async () => /in use on another device/.test(await text(page, '.toast')), 12000)
      const { rejected } = await mock.stats()
      assert.equal(rejected, 1)
      for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp']) { await page.key(key); await sleep(1300) }
      assert.equal((await mock.stats()).rejected, 1, 'previews pause instead of asking again')
      await moving(page, '.dock')
      await page.key('MediaStop')
      await until('main to stop', async () => (await mock.stats()).open === 0)
    }
    await mock.control('control?provider=harbour&elsewhere=2')
    await openChannel(page, 'Harbour News')
    await until('the limit message', async () => /[Cc]onnections? (is|may be) in use/.test(await text(page, '.problem')), 20000)
    const asked = (await mock.stats()).rejected
    assert.ok(asked <= (decoders === 1 ? 2 : 3), `asked ${asked} times before giving up`)
    await shot('limit')
    await mock.control('control?provider=harbour&elsewhere=0')
    await press(page, 'Try again', '.problem')
    await moving(page, '.theatre')
  },

  async 'a mistyped guide link'({ page, mock }) {
    await firstRun(page)
    await fill(page, 'Name', 'Harbour TV')
    await fill(page, 'Playlist link', `${mock.url}/harbour/${KEY}/playlist.m3u`)
    await fill(page, 'Guide link', `${mock.url}/wrong/epg.xml`)
    // A TV's storage can be slow. What was asked before the guide failed then
    // comes back after it, and mustn't hide the reason.
    await page.eval(`(() => {
      const encrypt = SubtleCrypto.prototype.encrypt
      window.saving = 0
      SubtleCrypto.prototype.encrypt = async function (how, key, data) {
        const text = new TextDecoder().decode(data)
        if (text.startsWith('{') && !text.includes('Nothing was found')) {
          window.saving++
          await new Promise((done) => setTimeout(done, 1500))
          setTimeout(() => window.saving--, 300)
        }
        return encrypt.call(this, how, key, data)
      }
    })()`)
    await press(page, 'Add source')
    await until('Home without a guide', () => has(page, '.home .card'), 30000)
    await press(page, 'Settings', '.header')
    const why = async () => /Guide: Nothing was found at this link/.test(await text(page, '.source'))
    await until('the reason', why, 15000)
    await until('storage to finish', async () => (await page.eval('window.saving')) === 0)
    assert.ok(await why(), 'an older answer hid the reason')
    assert.match(await text(page, '.source'), /16 channels/)
    // Correcting the link is all it takes.
    await press(page, 'Edit', '.source')
    await fill(page, 'Guide link', `${mock.url}/harbour/${KEY}/epg.xml`)
    await press(page, 'Save changes', 'form')
    await until('the guide', async () => /Guide covers \d+/.test(await text(page, '.source')) && !(await has(page, '.form__error')), 20000)
  },

  async 'a second provider, restart and removal'({ page, mock, shot, restart, files, archive, note, decoders, kind }) {
    await firstRun(page)
    await addHarbour(page, mock)
    await press(page, 'Settings', '.header')
    await press(page, 'Add source', '.settings')
    await press(page, 'Xtream login')
    await fill(page, 'Name', 'Lane')
    await fill(page, 'Server address', mock.url)
    await fill(page, 'Username', 'lane')
    await fill(page, 'Password', 'lane-pass-789')
    await press(page, 'Add source', 'form')
    await until('both sources', async () => /Lane[\s\S]*3 channels in 3 categories[\s\S]*Guide covers 3/.test(await text(page, '.settings')), 20000)
    await shot('two-sources')
    // Limits are per source: Lane allows one, so nothing is left for a preview.
    await openChannel(page, 'Lantern Films')
    await moving(page, '.theatre')
    await press(page, 'Mini player', '.theatre')
    await focusCard(page, 'Old Pier')
    await sleep(2500)
    if (page.codecs !== false) assert.deepEqual([(await mock.stats('lane')).peak, (await mock.stats('lane')).rejected], [1, 0])
    // Harbour still has room for its own preview.
    if (page.codecs !== false && decoders !== 1) {
      await focusCard(page, 'Meridian')
      await until('a preview from the other source', async () => (await mock.stats('harbour')).open === 1)
    }

    page = await restart()
    await firstRun(page)
    await until('Home after a restart', () => has(page, '.home .card'), 20000)
    assert.equal(await has(page, '.welcome'), false)
    let read = 0
    // The browser build is for development; it streams directly and is never shipped.
    for (const file of kind === 'web' ? [] : files()) {
      let raw
      try { raw = readFileSync(file).toString('latin1') } catch { continue /* the browser holds a few of its own files */ }
      read++
      for (const secret of [KEY, 'lane-pass-789', 'harbour/demo']) assert.ok(!raw.includes(secret), `${secret} found in ${file}`)
    }
    assert.ok(kind === 'web' || archive || read > 0, 'there was something to check')
    if (archive) for (const secret of [KEY, 'lane-pass-789']) assert.ok(!archive().includes(secret), `${secret} found in app storage`)
    note(archive ? 'app storage checked for private links' : `files checked for private links: ${read} of ${files().length}`)
    await press(page, 'Settings', '.header')
    assert.doesNotMatch(await page.eval('document.body.innerHTML'), new RegExp(`${KEY}|lane-pass`), 'links stay masked on screen')
    await press(page, 'Edit', '.settings')
    assert.match(await page.eval(`document.querySelector('[aria-label="Playlist link"]').value`), /•/)
    await press(page, 'Save changes', 'form')
    await until('the source list', () => has(page, '.source'))
    await press(page, 'Remove', '.source')
    await press(page, 'Remove for good', '.source')
    await until('one source left', async () => (await count(page, '.source')) === 1)
    await press(page, 'Refresh now', '.source')
    await until('the kept source to still work after an edit', async () => /16 channels/.test(await text(page, '.source')) && !(await has(page, '.bar')), 15000)
    assert.equal(await has(page, '.form__error'), false)
  },

  async 'turning a source off and on'({ page, mock, shot, restart }) {
    await firstRun(page)
    await addHarbour(page, mock)
    await press(page, 'Settings', '.header')
    await addLane(page, mock)
    const lane = '.source:nth-of-type(2)'
    /** Goes to the button with the remote and presses OK. */
    const choose = async (label) => {
      await page.eval(`document.querySelector('${lane} button').focus()`)
      for (let i = 0; i < 6 && (await focusedName(page)) !== label && (await page.eval('document.activeElement.innerText.trim()')) !== label; i++) await page.key('ArrowRight')
      assert.equal(await page.eval('document.activeElement.innerText.trim()'), label)
      await page.key('Enter')
    }
    /** Whether its channels are in the app, then back to its settings. */
    const listed = async (wanted) => {
      await press(page, 'Channels', '.header')
      await until('the other source', async () => /Harbour News/.test(await text(page, '.view')))
      const all = await text(page, '.view')
      assert.equal(/Lantern Films|Old Pier Sport|Quarry FM/.test(all), wanted, all.slice(0, 600))
      await press(page, 'Settings', '.header')
    }
    await listed(true)
    await choose('Turn off')
    await until('it to be off', async () => /Turn on/.test(await text(page, lane)), 5000)
    assert.match(await text(page, '.source:nth-of-type(1)'), /Turn off/, 'the other one stays on')
    assert.ok(await page.eval(`!!document.activeElement.closest('.source')`), 'the remote stays where it was')
    await shot('off')
    await listed(false)

    // Still off the next time.
    page = await restart()
    await firstRun(page)
    await until('Home', () => has(page, '.home .card'), 20000)
    await press(page, 'Settings', '.header')
    await until('it to be off still', async () => /Turn on/.test(await text(page, lane)))
    await choose('Turn on')
    await until('it to be on', async () => /Turn off/.test(await text(page, lane)), 5000)
    assert.match(await text(page, lane), /3 channels/, 'with its channels')
    await listed(true)

    // With nothing left to watch.
    await choose('Turn off')
    await until('it to be off', async () => /Turn on/.test(await text(page, lane)), 5000)
    await press(page, 'Turn off', '.source:nth-of-type(1)')
    await until('both to be off', async () => !/Turn off/.test(await text(page, '.settings')), 5000)
    for (const where of ['Channels', 'Home']) {
      await press(page, where, '.header')
      await until(`${where} to say why it is empty`, async () => /All your sources are turned off/.test(await text(page, '.view')))
    }
    await shot('all-off')
    await until('the way back', async () => { await page.key('ArrowDown'); return (await page.eval('document.activeElement.innerText.trim()')) === 'Open Sources' }, 5000)
    await page.key('Enter')
    await until('the sources', () => has(page, lane))
  },

  async 'locking, turning off or removing what is playing'({ page, mock, shot, note, together }) {
    await firstRun(page)
    await addHarbour(page, mock)
    await press(page, 'Settings', '.header')
    await addLane(page, mock)
    const [harbour, lane] = ['.source:nth-of-type(1)', '.source:nth-of-type(2)']
    /** Plays it in the corner, over the list of sources. */
    const corner = async (channel) => {
      await openChannel(page, channel)
      if (page.codecs !== false) await moving(page, '.theatre')
      await press(page, page.codecs !== false ? 'Mini player' : 'Keep browsing', '.theatre')
      if (page.codecs !== false) await until('the corner', () => has(page, '.dock'))
      await press(page, 'Settings', '.header')
      await until('the sources', () => has(page, lane))
    }
    const stopped = async (why) => {
      await until(`${why} to stop it`, async () => !(await has(page, '.dock')) && (await mock.stats()).open + (await mock.stats('lane')).open === 0, 8000)
      assert.ok(await has(page, harbour), 'with the settings still open')
    }

    await corner('Harbour News')
    await press(page, 'Lock', harbour)
    for (const digit of '25802580') { await until('the PIN prompt', () => has(page, '.pin')); await page.key(digit); await sleep(120) }
    await until('the lock', async () => /Locked/.test(await text(page, harbour)))
    await stopped('locking')
    await shot('locked')
    await press(page, 'Locked', harbour)
    await until('it to be open', async () => !/Locked/.test(await text(page, harbour)))

    await corner('Harbour News')
    await press(page, 'Turn off', harbour)
    await stopped('turning it off')
    await press(page, 'Turn on', harbour)
    await until('it to be on', async () => /Turn off/.test(await text(page, harbour)))

    // What another source sends goes on, until that one is removed.
    if (together > 1 && page.codecs !== false) {
      await press(page, 'Multiview', '.header')
      for (const name of ['Harbour News', 'Lantern Films']) {
        await until(`${name} in the picker`, () => page.eval(`(() => {
          const card = [].slice.call(document.querySelectorAll('.picker .card')).find((c) => (c.getAttribute('aria-label') || '').indexOf('${name}') === 0)
          if (card) card.focus()
          return !!card
        })()`))
        await page.key('Enter')
      }
      await press(page, 'Watch 2 together', '.picker')
      await until('both', async () => (await mock.stats()).open === 1 && (await mock.stats('lane')).open === 1)
      await sleep(3000)
      await press(page, 'Mini player', '.theatre')
      await press(page, 'Settings', '.header')
    } else await corner('Lantern Films')
    await press(page, 'Turn off', harbour)
    await until('it to be off', async () => /Turn on/.test(await text(page, harbour)))
    await until('only the other one', async () => (await mock.stats()).open === 0 && (page.codecs === false || (await mock.stats('lane')).open === 1), 8000)
    await sleep(1500)
    if (page.codecs !== false) await moving(page, '.dock')
    else note('needs video codecs for the picture')
    await press(page, 'Remove', lane)
    await press(page, 'Remove for good', lane)
    await stopped('removing it')
  },

  async 'what a provider says about the plan'({ page, mock, shot }) {
    await mock.control('control?provider=lane&limit=3&ends=5')
    await firstRun(page)
    // Nobody chose a number, so it follows the plan.
    await press(page, 'Xtream login')
    await fill(page, 'Name', 'Lane')
    await fill(page, 'Server address', mock.url)
    await fill(page, 'Username', 'lane')
    await fill(page, 'Password', 'lane-pass-789')
    await press(page, 'Add source')
    await until('Home', () => has(page, '.home .card'), 30000)
    await press(page, 'Settings', '.header')
    await until('the plan', async () => /3 streams at once\.\s+Your plan runs until [^.]+, 5 days from now\./.test(await text(page, '.source')), 15000)
    assert.ok(await has(page, '.source__plan.is-urgent'), 'the last days stand out')
    await shot('ends-soon')
    // This link holds no login that Coax knows, but the channels in it do. A number chosen by hand stays.
    await press(page, 'Add source', '.settings')
    await fill(page, 'Name', 'Harbour TV')
    await fill(page, 'Playlist link', `${mock.url}/harbour/${KEY}/playlist.m3u`)
    await press(page, '1', '[aria-label="Streams allowed at once"]')
    await press(page, 'Add source', 'form')
    const harbour = '.source:nth-of-type(2)'
    await until('the plan of a playlist', async () => /16 channels[\s\S]*1 stream at once \(your plan allows 2\)\.\s+Your plan runs until/.test(await text(page, harbour)), 20000)
    assert.equal(await has(page, `${harbour} .is-urgent`), false)
    await press(page, 'Edit', harbour)
    await press(page, 'Automatic', '[aria-label="Streams allowed at once"]')
    assert.match(await text(page, '.form'), /Your provider says 2\./)
    await shot('automatic')
    await press(page, 'Save changes', 'form')
    await until('the plan’s number', async () => /2 streams at once\./.test(await text(page, harbour)))
    // A plan that has ended says so after the next refresh.
    await mock.control('control?provider=lane&ends=-2')
    await press(page, 'Refresh now', '.source:nth-of-type(1)')
    await until('the end of the plan', async () => /Your plan ended on /.test(await text(page, '.source')), 15000)
    assert.doesNotMatch(await page.eval('document.body.innerHTML'), new RegExp(`${KEY}|lane-pass`), 'the answer repeats the login, which stays off the screen')
    await shot('ended')
  },

  async 'search, saving and channel keys'({ page, mock, shot, kind }) {
    await firstRun(page)
    await addHarbour(page, mock)
    await openSearch(page)
    await page.type('football')
    await until('results', async () => /Saturday Night Football/.test(await text(page, '.search__results')))
    await shot('search')
    // Holding OK on a channel shows its details, and only that.
    await press(page, 'Channels', '.header')
    await focusCard(page, 'Northline Sport')
    await page.hold()
    await until('details', () => has(page, '.sheet'))
    await shot('details')
    await sleep(500)
    assert.equal(await has(page, '.theatre'), false, 'holding did not also play')
    await page.key('Escape')
    await until('details to close', async () => !(await has(page, '.sheet')))
    await openChannel(page, 'Northline Sport')
    await moving(page, '.theatre')
    await press(page, 'Save channel', '.theatre')
    await page.key('PageDown')
    await until('the next channel', async () => /Little Acorns/.test(await text(page, '.osd__channel')))
    await moving(page, '.theatre')
    for (const digit of '101') await page.key(digit)
    await until('channel 101', async () => /Meridian One/.test(await text(page, '.osd__channel')), 8000)
    await moving(page, '.theatre')
    // Engines without codecs refuse at once and move on within the allowance.
    // So may the browser build, for development only: a browser can't tell when a connection has really closed.
    assert.ok((await mock.stats()).peak <= (page.codecs === false || kind === 'web' ? 2 : 1), 'changing channel closes the old one first')
    await press(page, 'Mini player', '.theatre')
    await press(page, 'Saved', '.header')
    await until('the saved channel', async () => /Northline Sport/.test(await text(page, '.grid')))
    await shot('saved')
  },

  async 'last channel and the sleep timer'({ page, mock, shot, kind, restart }) {
    await firstRun(page)
    await addHarbour(page, mock)
    const on = async (name) => {
      await until(name, async () => (await text(page, '.osd__channel')).includes(name))
      if (page.codecs !== false) await moving(page, '.theatre')
    }
    const notice = () => text(page, '.toast')
    await openChannel(page, 'Meridian One')
    await on('Meridian One')
    assert.ok(await page.eval(`document.querySelector('.theatre [aria-label="Last channel"]').disabled`), 'nothing to go back to yet')
    await page.key('0')
    await until('an explanation', async () => /no other channel/.test(await notice()))
    await openChannel(page, 'Little Acorns')
    await on('Little Acorns')
    await page.key('0')
    await on('Meridian One')
    await press(page, 'Last channel', '.theatre')
    await on('Little Acorns')
    // From a number to a channel, a 0 inside it is just a 0.
    for (const digit of '101') await page.key(digit)
    await on('Meridian One')
    await until('no message in the way', async () => (await notice()) === '')
    await shot('player')
    if (kind !== 'web') assert.ok((await mock.stats()).peak <= (page.codecs === false ? 2 : 1), 'going back closes the other channel first')
    page = await restart()
    await until('Home after a restart', () => has(page, '.home .card'), 20000)
    await openChannel(page, 'Northline Sport')
    await on('Northline Sport')
    // Some remotes have a button of their own for it.
    await page.key('MediaLast')
    await on('Meridian One')

    // Off, it leaves a channel on all night.
    await wait(page, 600)
    await sleep(6500)
    assert.equal(await notice(), '')
    assert.ok(await has(page, '.theatre'))
    await press(page, 'Mini player', '.theatre')
    await press(page, 'Settings', '.header')
    await press(page, 'Viewing', '.side')
    const chosen = () => text(page, '[aria-label="Sleep timer"] .is-active')
    assert.equal(await chosen(), 'Off')
    await press(page, '30 minutes', '[aria-label="Sleep timer"]')
    await until('the choice', async () => (await chosen()) === '30 minutes')
    await shot('settings')
    await openChannel(page, 'Northline Sport')
    await on('Northline Sport')
    await wait(page, 29.2)
    await until('the question', async () => /Still watching/.test(await notice()), 8000)
    await shot('asking')
    // The key that answers does nothing else: Back would have left the player.
    await sleep(5500)
    await page.key('Escape')
    await until('the question to go', async () => (await notice()) === '')
    await sleep(5500)
    assert.ok(await has(page, '.theatre'), 'the answer kept it on')
    assert.equal(await notice(), '')
    if (kind === 'windows' || kind === 'mac') {
      // The small window asks too. A mouse busy elsewhere is no answer, so it says what is.
      await page.key('p')
      await until('the small window', () => has(page, '.pip'))
      await wait(page, 29.2)
      await until('the question there', async () => /Point at this window/.test(await text(page, '.pip .toast')), 8000)
      await page.mouse('mouseMoved', 100, 100); await page.mouse('mouseMoved', 140, 110)
      await until('the question to go', async () => (await notice()) === '')
      await page.key('Escape')
      await until('the player', () => has(page, '.theatre'))
    }
    await wait(page, 30)
    await until('it to stop', async () => !(await has(page, '.theatre')), 8000)
    assert.match(await notice(), /sleep timer stopped/)
    assert.equal(await has(page, '.dock'), false)
    await until('the stream to be given back', async () => (await mock.stats()).open === 0)
    await shot('stopped')
    await page.key('ArrowDown')
    await until('the message to go', async () => (await notice()) === '')
  },

  async 'back to where you were'({ page, mock, shot, note }) {
    const here = async () => (await focusedName(page)).split(',')[0]
    const tab = () => page.eval(`document.querySelector('.view').className.split('--')[1]`)
    const scrolled = (selector) => page.eval(`Math.round(document.querySelector(${JSON.stringify(selector)}).scrollTop)`)
    const programme = () => text(page, '.guide__details .meta')
    /** Presses Back until the page changes: it may close a keyboard or leave a list first. */
    const goBack = async (to) => {
      const from = await tab()
      for (let i = 0; i < 3 && (await tab()) === from; i++) { await page.key('Escape'); await sleep(500) }
      assert.equal(await tab(), to, `Back from ${from}`)
    }
    await firstRun(page)
    await fill(page, 'Name', 'Bulk')
    await fill(page, 'Playlist link', `${mock.url}/harbour/${KEY}/playlist.m3u?extra=3000`)
    await fill(page, 'Guide link', `${mock.url}/harbour/${KEY}/epg.xml`)
    await press(page, 'Add source')
    await until('Home', () => has(page, '.home .card'), 60000)
    await until('the guide', async () => (await text(page, '.stage__text')).includes(' – '), 15000)

    // Through every page, leaving something to come back to on each.
    await until('a card in focus', async () => { await page.key('ArrowDown'); return /\w/.test(await here()) })
    await page.key('ArrowDown'); await page.key('ArrowDown'); await page.key('ArrowRight')
    await sleep(600)
    const [card, rows] = [await here(), await scrolled('.rows')]
    assert.ok(rows > 0, 'Home is scrolled')
    await press(page, 'Channels', '.header')
    await focusCard(page, 'Meridian One')
    for (let i = 0; i < 12; i++) { await page.key('PageDown'); await sleep(120) }
    await sleep(600)
    const [far, grid] = [await here(), await scrolled('.grid')]
    assert.match(far, /Bulk channel \d+/)
    await openSearch(page)
    await page.type('football')
    await until('results', async () => /Saturday Night Football/.test(await text(page, '.search__results')))
    await press(page, 'TV Guide', '.header')
    await until('the guide grid', () => has(page, '.guide__cell'))
    await page.key('ArrowDown'); await page.key('ArrowDown'); await page.key('ArrowRight')
    await sleep(400)
    const chosen = await programme()
    assert.match(chosen, /\w/)
    await press(page, 'Settings', '.header')
    await press(page, 'Viewing', '.side')

    await goBack('guide')
    await until('the same programme', async () => (await programme()) === chosen)
    await goBack('search')
    assert.equal(await page.eval(`document.querySelector('.search input').value`), 'football')
    await until('the results again', async () => /Saturday Night Football/.test(await text(page, '.search__results')))
    await goBack('channels')
    await until('the same channel', async () => (await here()) === far)
    assert.ok(Math.abs((await scrolled('.grid')) - grid) < 3, 'the list is where it was')
    await shot('channels')
    await goBack('home')
    await until('the same card', async () => (await here()) === card)
    assert.ok(Math.abs((await scrolled('.rows')) - rows) < 3, 'the rows are where they were')
    note(`returned to ${far} and ${card}`)

    // From the guide, Back returns to the channel that is on, and then to where it was opened.
    // Watching adds a row to Home, so the card is no longer as many rows down.
    await page.key('Enter')
    await until('the player', () => has(page, '.theatre'))
    await sleep(1500)
    const failed = await has(page, '.problem')
    await press(page, 'TV guide', failed ? '.problem' : '.theatre')
    await until('the guide', async () => (await tab()) === 'guide' && !(await has(page, '.theatre')))
    await sleep(500)
    await page.key('Escape')
    if (!failed) {
      await until('the player again', () => has(page, '.theatre'))
      await sleep(500)
      for (let i = 0; i < 2 && (await has(page, '.theatre')); i++) { await page.key('Escape'); await sleep(500) }
      assert.ok(await has(page, '.dock'), 'the channel stays on in the corner')
    }
    await until('Home again', async () => (await tab()) === 'home')
    await until('the card it was opened from', async () => (await here()) === card)
    if (!failed) {
      // Nothing is left to go back to, so Back stops the channel.
      await page.key('Escape')
      await until('the corner to close', async () => !(await has(page, '.dock')))
    }

    const button = '.header [aria-label="Back"]'
    if (!(await has(page, button))) return note('no button on screen: the remote has a Back key')
    const off = () => page.eval(`document.querySelector(${JSON.stringify(button)}).disabled`)
    assert.equal(await off(), true, 'nothing to go back to')
    await press(page, 'Channels', '.header')
    assert.equal(await off(), false)
    assert.equal(await page.eval(`document.querySelector(${JSON.stringify(button)}).title`), 'Back to Home')
    await shot('button')
    await press(page, 'Back', '.header')
    await until('Home by button', async () => (await tab()) === 'home')
    // The mouse's own Back button, from a page and from the player.
    const side = async () => { for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: 900, y: 500, button: 'back', buttons: type === 'mousePressed' ? 8 : 0, clickCount: 1 }) }
    await press(page, 'Channels', '.header')
    await focusCard(page, 'Meridian One')
    await side()
    await until('Home by mouse', async () => (await tab()) === 'home')
    await press(page, 'Channels', '.header')
    await focusCard(page, 'Meridian One')
    await page.key('Enter')
    await until('the player', () => has(page, '.theatre'))
    await sleep(1200)
    if (!(await has(page, '.problem'))) {
      await shot('player')
      await press(page, 'Back', '.theatre')
      await until('the corner', () => has(page, '.dock'))
      assert.equal(await tab(), 'channels')
    }
  },

  async 'keeping your place'({ page, mock, note }) {
    // The programme in a card's name can change at any minute; the channel can't.
    const here = async () => (await focusedName(page)).split(',')[0]
    const visit = async () => {
      await page.key('Enter')
      await until('the player', () => has(page, '.theatre'))
      await sleep(1200)
      await press(page, (await has(page, '.problem')) ? 'Keep browsing' : 'Mini player', '.theatre')
      await sleep(900)
    }
    const save = async (label) => {
      await page.hold()
      await until('details', () => has(page, '.sheet'))
      await press(page, label, '.sheet')
      await sleep(700)
      await page.key('Escape')
      await until('details to close', async () => !(await has(page, '.sheet')))
      await sleep(500)
    }
    await firstRun(page)
    await fill(page, 'Name', 'Bulk')
    await fill(page, 'Playlist link', `${mock.url}/harbour/${KEY}/playlist.m3u?extra=3000`)
    await fill(page, 'Guide link', `${mock.url}/harbour/${KEY}/epg.xml`)
    await press(page, 'Add source')
    await until('Home', () => has(page, '.home .card'), 60000)
    await until('the guide', async () => (await text(page, '.stage__text')).includes(' – '), 15000)

    // Watching a channel from far down the list, and coming back to it.
    await press(page, 'Channels', '.header')
    await focusCard(page, 'Meridian One')
    for (let i = 0; i < 12; i++) { await page.key('PageDown'); await sleep(120) }
    await sleep(500)
    const far = await here()
    assert.match(far, /Bulk channel \d+/)
    await visit()
    assert.equal(await here(), far, 'back on the channel in the list')
    await page.key('ArrowRight')
    const beside = await here()
    assert.match(beside, /Bulk channel \d+/)
    assert.notEqual(beside, far)
    await save('Save channel')
    assert.equal(await here(), beside, 'saving keeps the place')
    note(`stayed on ${far} and ${beside}`)

    await press(page, 'Home', '.header')
    await until('a card in focus', async () => { await page.key('ArrowDown'); return /\w/.test(await here()) })
    await page.key('ArrowDown'); await page.key('ArrowDown'); await page.key('ArrowRight')
    await sleep(500)
    const card = await here()
    assert.match(card, /\w/)
    await visit()
    assert.equal(await here(), card, 'back on the card on Home')

    // An item that goes away hands over to its neighbour.
    await save('Save channel')
    await press(page, 'Saved', '.header')
    await until('two saved channels', async () => (await count(page, '.grid .card:not(.card--blank)')) === 2)
    await focusCard(page, card)
    await save('Saved')
    await until('one saved channel', async () => (await count(page, '.grid .card:not(.card--blank)')) === 1)
    await sleep(600)
    assert.equal(await here(), beside, 'on to the channel that is left')

    await press(page, 'Settings', '.header')
    await press(page, 'Categories', '.side')
    const pin = `[].slice.call(document.querySelectorAll('.setrow')).find((r) => /^News/.test(r.innerText)).querySelector('button')`
    await until('the categories', () => page.eval(`!!(${pin})`))
    await page.eval(`${pin}.focus()`)
    await page.key('Enter')
    await until('the pin', () => page.eval(`${pin}.innerText.trim() === 'On Home'`))
    await sleep(700)
    assert.equal(await page.eval(`document.activeElement === ${pin}`), true, 'still on the button that was pressed')
  },

  async 'a PIN for categories and sources'({ page, mock, shot, restart, note, app }) {
    const typePin = async (page, pin) => {
      await until('the PIN prompt', () => has(page, '.pin'))
      for (const digit of pin) await page.key(digit)
    }
    const prompt = (page) => page.eval(`(document.querySelector('.pin h2') || { innerText: '' }).innerText`)
    const gone = (page) => until('the prompt to close', async () => !(await has(page, '.pin')))
    const row = (name) => `[].slice.call(document.querySelectorAll('.setrow')).find((r) => r.innerText.indexOf('${name}') === 0)`
    const side = (page) => text(page, '.side')
    const grid = (page, wanted, sight = true) => until(`${wanted} ${sight ? 'in' : 'out of'} sight`, async () => {
      const shown = await text(page, '.grid')
      return /\w/.test(shown) && shown.includes(wanted) === sight
    })

    await firstRun(page)
    await addHarbour(page, mock)
    await press(page, 'Channels', '.header')
    await grid(page, 'Harbour News')

    // The first lock asks for a new PIN, and typing it differently the second time starts over.
    await press(page, 'Settings', '.header')
    await press(page, 'Categories', '.side')
    await until('the categories', () => page.eval(`!!${row('News')}`))
    const lock = `[].slice.call(${row('News')}.querySelectorAll('button')).pop()`
    await page.eval(`${lock}.focus()`)
    await page.key('Enter')
    await until('a new PIN', async () => (await prompt(page)) === 'Choose a PIN')
    await shot('choose')
    await typePin(page, '2580')
    await until('the second time', async () => (await prompt(page)) === 'Type it once more')
    await typePin(page, '2581')
    await until('another go', async () => /weren’t the same/.test(await text(page, '.pin__note')))
    await typePin(page, '2580')
    await until('the second time', async () => (await prompt(page)) === 'Type it once more')
    // By arrows alone, for remotes without number keys: 2, 5, 8 and 0 lie below each other.
    await until('the first key', async () => (await focusedName(page)) === '5')
    await page.key('ArrowUp')
    for (let i = 0; i < 4; i++) { if (i) await page.key('ArrowDown'); await page.key('Enter') }
    await gone(page)
    await until('the lock', () => page.eval(`${lock}.innerText.trim() === 'Locked'`))
    assert.equal(await page.eval(`document.activeElement === ${lock}`), true, 'back on the button that was pressed')
    await shot('locked-category')

    // Leaving Settings closes it.
    await press(page, 'Channels', '.header')
    await grid(page, 'Harbour News', false)
    assert.match(await side(page), /News/, 'the category itself is still listed')
    assert.equal(await count(page, '.side .icon'), 1, 'with a lock')
    await shot('channels')
    await press(page, 'Home', '.header')
    await until('Home without it', async () => { const all = await text(page, '.home'); return /Meridian/.test(all) && !/Harbour News|Tideway/.test(all) })
    await openSearch(page)
    await page.type('harbour news')
    await until('no results', async () => /Nothing matches/.test(await text(page, '.search__results')))

    // The wrong PIN changes nothing, the right one opens the category.
    const news = `[].slice.call(document.querySelectorAll('.side .side__item')).find((b) => b.innerText.indexOf('News') === 0)`
    await press(page, 'Channels', '.header')
    await until('the category', () => page.eval(`!!${news}`))
    await page.eval(`${news}.focus()`)
    await page.key('Enter')
    await typePin(page, '1111')
    await until('a refusal', async () => /isn’t the PIN/.test(await text(page, '.pin__note')))
    await shot('wrong')
    await typePin(page, '2580')
    await gone(page)
    await grid(page, 'Harbour News')
    await grid(page, 'Meridian', false)

    // Locking again stops what is playing of it.
    await openChannel(page, 'Harbour News')
    if (page.codecs !== false) await moving(page, '.theatre')
    await press(page, page.codecs !== false ? 'Mini player' : 'Keep browsing', '.theatre')
    await press(page, 'Lock again', '.header')
    await grid(page, 'Harbour News', false)
    await until('the player to stop', async () => !(await has(page, '.dock')) && (await mock.stats()).open === 0, 8000)
    await grid(page, 'Meridian')

    // Number keys don't get around it.
    await openChannel(page, 'Meridian One')
    for (const digit of '102') await page.key(digit)
    await sleep(2500)
    assert.match(await text(page, '.osd__channel'), /Meridian One/)

    if (app.leave && page.codecs !== false) {
      // A TV put aside closes it too, and what was playing of it doesn't come back.
      await press(page, 'Mini player', '.theatre')
      await page.eval(`${news}.click()`)
      await typePin(page, '25')
      await until('the last message to go', async () => !(await has(page, '.toast')))
      await shot('prompt')
      await typePin(page, '80')
      await gone(page)
      await grid(page, 'Harbour News')
      await openChannel(page, 'Harbour News')
      await moving(page, '.theatre')
      await app.leave(page)
      await until('the stream to be given back', async () => (await mock.stats()).open === 0, 8000)
      await sleep(1500)
      await app.comeBack(page)
      await until('the list', () => has(page, '.shell'))
      await sleep(1500)
      assert.equal(await has(page, '.theatre'), false, 'the player is closed')
      assert.equal((await mock.stats()).open, 0, 'and nothing plays')
      await grid(page, 'Harbour News', false)
    } else note('only TV apps with video are put aside')

    // A whole source: only its name is left.
    page = await restart()
    await until('Home after a restart', () => has(page, '.home .card'), 20000)
    assert.doesNotMatch(await text(page, '.home'), /Harbour News/)
    await press(page, 'Settings', '.header')
    await press(page, 'Lock', '.source')
    await typePin(page, '2580')
    await gone(page)
    await until('the lock', async () => /Locked/.test(await text(page, '.source')))
    await shot('locked-source')
    await press(page, 'Home', '.header')
    await until('an empty Home', async () => /Everything here is locked/.test(await text(page, '.home')))
    await sleep(700)
    if ((await focusedName(page)) !== 'Type the PIN') await page.key('ArrowDown')
    assert.equal(await focusedName(page), 'Type the PIN', 'the way in is within reach of a remote')
    await shot('home')
    await press(page, 'Settings', '.header')
    await press(page, 'Edit', '.source')
    await until('the PIN prompt', () => has(page, '.pin'))
    await page.key('Escape')
    await gone(page)
    assert.equal(await has(page, '.settings form'), false, 'no way to its link')
    await press(page, 'Channels', '.header')
    await until('only its name', async () => /Harbour TV/.test(await side(page)) && !/Films|Sport/.test(await side(page)))
    await page.eval(`[].slice.call(document.querySelectorAll('.side .side__item')).pop().click()`)
    await typePin(page, '2580')
    await gone(page)
    await grid(page, 'Meridian')
    assert.match(await side(page), /Films/)
    // Nobody touches it for half an hour.
    await wait(page, 31)
    await until('it to close by itself', async () => /Harbour TV/.test(await side(page)) && !/Films/.test(await side(page)), 12000)

    // Forgotten: the PIN goes, and the source with it.
    await press(page, 'Settings', '.header')
    await press(page, 'PIN lock', '.side')
    await until('what is locked', async () => /Harbour TV[^]*The whole source|News[^]*Category in Harbour TV/.test(await text(page, '.settings')))
    await shot('settings')
    await press(page, 'Turn PIN off', '.settings')
    await press(page, 'Forgotten it?', '.pin')
    assert.match(await text(page, '.pin'), /Harbour TV/)
    await shot('forgotten')
    await press(page, 'Remove the source and the PIN', '.pin')
    await gone(page)
    await until('no PIN', async () => /Choose a PIN/.test(await text(page, '.settings')))
    await press(page, 'Sources', '.side')
    await until('no sources', async () => /Add a playlist to start watching/.test(await text(page, '.settings')))
  },

  async 'pairing a TV with the computer'({ page, mock, shot, note, kind, app }) {
    const onPc = kind === 'windows' || kind === 'mac'
    if (!onPc && kind !== 'android' && !kind.startsWith('webos')) return note('needs a computer and a TV on one network')
    if (kind !== 'mac' && !existsSync(process.env.COAX_EXE ?? 'target/release/coax.exe')) return note('needs the Windows app: npm run desktop:build')
    // The other half is just as real, and they find each other over the network.
    const { url, pairPort } = app.join ? await app.join(mock) : { url: mock.url, pairPort: app.pairPort }
    mock.url = url
    const other = await TARGETS[onPc ? 'webos' : 'windows'](mock, { pairPort })
    const otherPage = await other.open()
    const [pc, tv] = onPc ? [page, otherPage] : [otherPage, page]
    const code = () => until('a code on the TV', async () => (await text(tv, '.pair__code')).replace(/\D/g, ''))
    const choose = () => until('the TV in the list', () => pc.eval(`(() => { const tv = document.querySelector('.settings .line'); if (tv) tv.click(); return !!tv })()`))
    const label = () => pc.eval(`[...document.querySelectorAll('.settings input')].map((i) => i.getAttribute('aria-label') || '').find((name) => name.startsWith('Code shown on ')) || ''`)
    let name
    const type = async (digits) => {
      name = (await until('a field for the code', label)).replace('Code shown on ', '')
      await fill(pc, `Code shown on ${name}`, digits)
    }
    /** Opens the question and answers it: only these sources stay ticked. */
    const send = async (...names) => {
      await press(pc, 'Send to a device', '.settings')
      await until('the question', () => has(pc, '.choose'))
      await tickOnly(pc, names)
      await press(pc, 'Continue', '.choose')
    }
    try {
      await firstRun(pc)
      await addHarbour(pc, mock)
      await firstRun(tv)
      await press(pc, 'Settings', '.header')
      await addLane(pc, mock)
      // Escape leaves the question and nothing else.
      await press(pc, 'Send to a device', '.settings')
      await until('the question', () => has(pc, '.choose'))
      assert.deepEqual(await ticks(pc), [['Harbour TV', true], ['Lane', true]])
      if (onPc) await shot('choose')
      await pc.key('Escape')
      await until('the question to go', async () => !(await has(pc, '.choose')))
      assert.equal(await count(pc, '.source'), 2)
      const started = Date.now()
      await send('Harbour TV', 'Lane')
      await choose()
      const first = await code()
      note(`the code was on the TV ${Date.now() - started} ms after the click`)
      await shot('code')
      await type(first === '111111' ? '222222' : '111111')
      await until('a new code', async () => (await code()) !== first)
      await until('the reason on the computer', async () => /isn’t the code/.test(await text(pc, '.settings')))
      await type(await code())
      await until('the computer to say so', async () => (await text(pc, '.settings')).includes(`Harbour TV and Lane are on ${name} now`))
      // Nothing was pressed on the TV, and it goes on to Home by itself.
      await until('Home on the TV', () => has(tv, '.home .card'), 30000)
      assert.equal(await has(tv, '.pair'), false)
      await press(tv, 'Settings', '.header')
      await until('the same source on the TV', async () => /Harbour TV[\s\S]*16 channels[\s\S]*Guide covers[\s\S]*2 streams at once/.test(await text(tv, '.source')), 20000)
      await until('the other one, with its channels', async () => /Lane[\s\S]*3 channels[\s\S]*Guide covers/.test(await text(tv, '.settings')), 20000)
      assert.doesNotMatch(await tv.eval('document.body.innerHTML'), new RegExp(KEY), 'links stay masked on the TV')

      // Again, but the viewer declines with the remote, and then changes their mind.
      await press(pc, 'Done', '.settings')
      await send('Harbour TV')
      await choose()
      await code()
      await tv.key('Escape')
      await until('the code to go', async () => !(await has(tv, '.pair')))
      assert.equal(await has(tv, '.source'), true, 'Back did nothing else')
      await until('the computer to notice', async () => /was stopped on/.test(await text(pc, '.settings')))
      await choose()
      await type(await code())
      await until('nothing new', async () => /already has everything/.test(await text(tv, '.toast')))
      await until('only the chosen one to go', async () => (await text(pc, '.settings')).includes(`Harbour TV is on ${name} now`))
      assert.equal(await count(tv, '.source'), 2, 'pairing twice adds nothing twice')

      // Closing the panel on the computer clears the TV's screen.
      await press(pc, 'Done', '.settings')
      await send('Lane')
      await choose()
      await code()
      await press(pc, 'Cancel', '.settings')
      await until('the code to go', async () => !(await has(tv, '.pair')))
      note(`paired with ${name}`)
      for (const line of otherPage.logs.filter((l) => /^(exception|error)/.test(l))) assert.fail(line)
    } finally {
      await other.shut(otherPage).catch(() => {})
      other.clean()
    }
  },

  async 'sending sources from a TV'({ page, mock, shot, note, kind, app, restart }) {
    const onPc = kind === 'windows' || kind === 'mac'
    if (!onPc && kind !== 'android' && !kind.startsWith('webos')) return note('needs a computer and a TV on one network')
    if (kind !== 'mac' && !existsSync(process.env.COAX_EXE ?? 'target/release/coax.exe')) return note('needs the Windows app: npm run desktop:build')
    const { url, pairPort } = app.join ? await app.join(mock) : { url: mock.url, pairPort: app.pairPort }
    mock.url = url
    // A Windows PC can't be called, so it does the calling.
    const other = await TARGETS[onPc ? 'webos' : 'windows'](mock, { pairPort, pairAs: ',here,asks' })
    let otherPage = await other.open()
    if (onPc) { app.pairAs = ',here,asks'; page = await restart() }
    let [pc, tv] = onPc ? [page, otherPage] : [otherPage, page]
    const code = () => until('a code on the computer', async () => (await text(pc, '.pair__code')).replace(/\D/g, ''))
    const panel = () => until('the panel', async () => /Waiting for the other device/.test(await text(pc, 'body')))
    const typed = () => tv.eval(`document.querySelector('.code__digits') && document.querySelector('.code__digits').textContent`)
    const on = () => tv.eval(`document.activeElement.getAttribute('aria-label') || document.activeElement.innerText`)
    const field = () => until('the keys', async () => (await typed()) !== null && (await on()) === '5')
    const send = async (...names) => {
      await press(tv, 'Send to a device', '.settings')
      await until('the question', () => has(tv, '.choose'))
      await tickOnly(tv, names)
      await press(tv, 'Continue', '.choose')
    }
    try {
      await firstRun(tv)
      await addHarbour(tv, mock)
      await press(tv, 'Settings', '.header')
      await addLane(tv, mock)
      await firstRun(pc)
      await press(pc, 'Get from a device')
      await panel()
      await press(tv, 'Send to a device', '.settings')
      await until('the question', () => has(tv, '.choose'))
      assert.deepEqual(await ticks(tv), [['Harbour TV', true], ['Lane', true]])
      // With the remote alone: up to the second one, off and on again, and back to Continue.
      const under = () => tv.eval(`(() => { const at = document.activeElement.closest('.choose [data-f]'); return at && at.innerText.split('\\n')[0].trim() })()`)
      await until('Continue under the remote', async () => (await under()) === 'Continue')
      await keys(tv, ['ArrowUp', 'ArrowUp'])
      assert.equal(await under(), 'Harbour TV')
      await tv.key('ArrowDown')
      assert.equal(await under(), 'Lane')
      if (!onPc) await shot('choose')
      await tv.key('Enter')
      assert.deepEqual(await ticks(tv), [['Harbour TV', true], ['Lane', false]])
      await tv.key('Enter')
      await tv.key('ArrowDown')
      assert.equal(await under(), 'Continue')
      await tv.key('Enter')
      // Somebody waits at that computer, so it needs no choosing.
      const first = await code()
      await field()
      // Number keys, and Back for a wrong one.
      await keys(tv, ['1', '2', 'Escape'])
      await until('one digit less', async () => (await typed()) === '1')
      if (!onPc) await shot('code')
      await keys(tv, [...(first === '111111' ? '12222' : '11111')])
      await until('a new code', async () => (await code()) !== first)
      await until('the reason on the TV', async () => /isn’t the code/.test(await text(tv, '.settings')))
      assert.equal(await typed(), '')
      // And the keys on the screen, for a remote without numbers.
      const right = await code()
      for (const digit of right.slice(0, 5)) await press(tv, digit, '.code__keys')
      assert.equal(await typed(), right.slice(0, 5))
      await press(tv, right[5], '.code__keys')
      await until('the TV to say so', async () => /Harbour TV and Lane are on .+ now/.test(await text(tv, '.settings')))
      if (!onPc) await shot('sent')
      await until('Home on the computer', () => has(pc, '.home .card'), 30000)
      await press(pc, 'Settings', '.header')
      await until('both sources there', async () => /Harbour TV[\s\S]*16 channels[\s\S]*2 streams at once[\s\S]*Lane[\s\S]*3 channels/.test(await text(pc, '.settings')), 20000)
      assert.doesNotMatch(await pc.eval('document.body.innerHTML'), new RegExp(KEY), 'links stay masked')

      // Done with that, the TV can be sent something again.
      await press(tv, 'Done', '.settings')
      await press(pc, 'Send to a device', '.settings')
      await until('the question', () => has(pc, '.choose'))
      await press(pc, 'Continue', '.choose')
      await until('the TV in the list', () => pc.eval(`(() => { const it = document.querySelector('.settings .line'); if (it) it.click(); return !!it })()`))
      await until('a code on the TV', () => has(tv, '.pair__code'))
      await press(pc, 'Cancel', '.settings')
      await until('it to go', async () => !(await has(tv, '.pair__code')))

      if (app.join || (onPc && !other.leave)) return note('an emulator can’t call anyone, so only the computer did')
      // A Mac waits for the TV to call. It opens while the TV is aside: here both are one computer.
      const leaving = onPc ? other : app
      await leaving.leave(tv)
      if (onPc) { app.pairAs = ',here,waits'; pc = await restart() }
      else { other.pairAs = ',here,waits'; await other.shut(pc); pc = otherPage = await other.open() }
      await firstRun(pc)
      await until('Home', () => has(pc, '.home .card'), 20000)
      await press(pc, 'Settings', '.header')
      await press(pc, 'Get from a device', '.settings')
      await panel()
      await leaving.comeBack(tv)
      await send('Lane')
      await code()
      await field()
      await pc.key('Escape')
      await until('the TV to notice', async () => /was stopped on/.test(await text(tv, '.settings')))
      // The device is under the remote's focus, ready to try again.
      assert.equal(await tv.eval(`document.activeElement.classList.contains('line')`), true)
      await tv.key('Enter')
      const last = await code()
      await field()
      await keys(tv, [...last])
      await until('nothing new', async () => /already has everything/.test(await text(pc, '.toast')))
      await until('only that one to go', async () => /^Send to a device\s+Lane is on /.test((await text(tv, '.settings')).trim()))

      // Put aside in the middle, the TV lets go.
      await press(tv, 'Done', '.settings')
      await press(pc, 'Get from a device', '.settings')
      await panel()
      await send('Lane')
      await code()
      await leaving.leave(tv)
      await until('the code to go', async () => !(await has(pc, '.pair__code')))
      await leaving.comeBack(tv)
      assert.equal(await has(tv, '.source'), true, 'the panel closed')
      for (const line of otherPage.logs.filter((l) => /^(exception|error)/.test(l))) assert.fail(line)
    } finally {
      await other.shut(otherPage).catch(() => {})
      other.clean()
    }
  },

  async 'sending sources to another computer'({ page, mock, shot, note, kind, app, restart }) {
    if (kind !== 'windows' && kind !== 'mac') return note('needs two computers')
    // Each behaves like either system: a Mac waits for calls, and a Windows PC has to ask first.
    app.pairAs = ',here,waits'
    page = await restart()
    const other = await TARGETS[kind](mock, { pairPort: app.pairPort, pairAs: ',here,asks' })
    let there = await other.open()
    const code = (on) => until('a code', async () => (await text(on, '.pair__code')).replace(/\D/g, ''))
    const send = async (from) => {
      await press(from, 'Settings', '.header')
      await press(from, 'Send to a device', '.settings')
    }
    const type = async (from, digits) => {
      const label = await until('a field for the code', () => from.eval(`([...document.querySelectorAll('.settings input')].map((i) => i.getAttribute('aria-label') || '').find((name) => name.startsWith('Code shown on ')) || '')`))
      await fill(from, label, digits)
    }
    try {
      await firstRun(page)
      await addHarbour(page, mock)
      await firstRun(there)
      assert.equal(await there.eval(`!!document.activeElement.closest('.welcome__main')`), true, 'the form comes first')
      // Escape leaves the panel and not the app.
      await press(there, 'Get from a device')
      await until('the panel', async () => /Waiting for the other device/.test(await text(there, '.welcome__main')))
      await there.key('Escape')
      await until('the form again', () => has(there, '.welcome form'))
      await press(there, 'Get from a device')
      assert.match(await until('the way for two Windows PCs', async () => (await text(there, '.welcome__main')).match(/Let Windows PCs find this one/)?.[0]), /Let/)
      await there.shot(`target/e2e/${kind}/sending-sources-to-another-computer-waiting.png`)

      // From a Mac to a Windows PC, which has to do the calling.
      const started = Date.now()
      await send(page)
      const first = await code(there)
      note(`to a PC that can’t be called: the code was there after ${Date.now() - started} ms`)
      await there.shot(`target/e2e/${kind}/sending-sources-to-another-computer-code.png`)
      await type(page, first === '111111' ? '222222' : '111111')
      await until('a new code', async () => (await code(there)) !== first)
      await until('the reason', async () => /isn’t the code/.test(await text(page, '.settings')))
      await shot('wrong')
      await type(page, await code(there))
      await until('the sender to say so', async () => /Harbour TV is on .+ now/.test(await text(page, '.settings')))
      await until('Home on the other computer', () => has(there, '.home .card'), 30000)
      assert.equal(await has(there, '.pair'), false)
      await press(there, 'Settings', '.header')
      await until('the same source', async () => /Harbour TV[\s\S]*16 channels[\s\S]*Guide covers[\s\S]*2 streams at once/.test(await text(there, '.source')), 20000)
      assert.doesNotMatch(await there.eval('document.body.innerHTML'), new RegExp(KEY), 'links stay masked')

      // Back from the Windows PC to the Mac, with a source that is new there.
      await addLane(there, mock)
      await press(page, 'Done', '.settings')
      await press(page, 'Get from a device', '.settings')
      await until('the panel', async () => /Waiting for the other device/.test(await text(page, '.settings')))
      assert.doesNotMatch(await text(page, '.settings'), /Windows/, 'nothing to ask for on a Mac')
      await send(there)
      assert.deepEqual(await ticks(there), [['Harbour TV', true], ['Lane', true]])
      await tickOnly(there, [])
      assert.equal(await there.eval(`document.querySelector('.choose .btn--primary').disabled`), true, 'nothing to go on with')
      await tickOnly(there, ['Harbour TV', 'Lane'])
      await press(there, 'Continue', '.choose')
      await code(page)
      await page.key('Escape')
      await until('the code to go', async () => !(await has(page, '.pair')))
      await until('the sender to notice', async () => /was stopped on/.test(await text(there, '.settings')))
      await until('it in the list', () => there.eval(`(() => { const it = document.querySelector('.settings .line'); if (it) it.click(); return !!it })()`))
      await type(there, await code(page))
      await until('the sender to say so', async () => /Harbour TV and Lane are on .+ now/.test(await text(there, '.settings')))
      await until('the new source', async () => /Lane[\s\S]*3 channels/.test(await text(page, '.settings')), 20000)
      assert.equal(await count(page, '.source'), 2, 'and nothing twice')

      // Between two Windows PCs one has to allow being called.
      await press(there, 'Done', '.settings')
      app.pairAs = ',here,asks'
      page = await restart()
      await firstRun(page)
      await until('Home', () => has(page, '.home .card'), 20000)
      await press(page, 'Settings', '.header')
      await press(page, 'Get from a device', '.settings')
      await until('the panel', async () => /Waiting for the other device/.test(await text(page, '.settings')))
      // One that is turned off waits to be asked for, and arrives turned on.
      await press(there, 'Turn off', '.source:nth-of-type(2)')
      await until('it to be off', async () => /Turn on/.test(await text(there, '.source:nth-of-type(2)')))
      await send(there)
      assert.deepEqual(await ticks(there), [['Harbour TV', true], ['Lane', false]])
      assert.match(await text(there, '.choose'), /turned off here/)
      await there.shot(`target/e2e/${kind}/sending-sources-to-another-computer-choose.png`)
      await tickOnly(there, ['Lane'])
      await press(there, 'Continue', '.choose')
      await sleep(2500)
      assert.equal(await has(there, '.settings .line'), false, 'not found before it is allowed')
      await press(page, 'Let Windows PCs find this one', '.settings')
      await type(there, await code(page))
      await until('nothing new', async () => /already has everything/.test(await text(page, '.toast')))
      assert.equal(await count(page, '.source'), 2)
      assert.doesNotMatch(await text(page, '.settings'), /Turn on/)
      for (const line of there.logs.filter((l) => /^(exception|error)/.test(l))) assert.fail(line)
    } finally {
      await other.shut(there).catch(() => {})
      other.clean()
    }
  },

  async 'a newer version on LG TVs, with and without root'({ page, mock, shot, note, kind, restart }) {
    if (!kind.startsWith('webos')) return note('only LG TVs update this way')
    const release = { version: '9.9.9', webos: { url: 'https://github.com/404Developer/coax/releases/download/v9.9.9/app.ipk', sha256: 'ab'.repeat(32) } }
    // GitHub's answer, given at the TV's own relay.
    const publish = (page) => page.eval(`(() => {
      const real = window.fetch
      window.fetch = (at, how) => /latest\\.json/.test(how && how.body) ? Promise.resolve(new Response('newest')) : /newest$/.test(at) ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify(release))})) : real(at, how)
    })()`)
    const look = async (page) => {
      await press(page, 'Settings', '.header')
      await press(page, 'About Coax', '.side')
      await press(page, 'Look for updates', '.settings')
      await until('the news', async () => /Coax 9\.9\.9 is out/.test(await text(page, '.settings')), 10000)
      assert.equal(await has(page, '.pill__new'), true, 'a dot on Settings')
    }
    const button = (page) => page.eval(`([].slice.call(document.querySelectorAll('.settings .btn--primary'))[0] || { innerText: '' }).innerText.trim()`)
    await firstRun(page)
    await addHarbour(page, mock)
    await publish(page)
    await look(page)
    assert.match(await text(page, '.settings'), /can’t install it from here/)
    assert.equal(await button(page), '', 'no button that could not work')
    await shot('without-root')

    page = await restart()
    await until('Home', () => has(page, '.home .card'), 20000)
    await publish(page)
    await page.eval(`void (window.homebrew = (method, params, reply) => { if (method === 'checkRoot') return reply({ returnValue: true }); window.asked = params; window.answer = reply })`)
    await look(page)
    // By remote, so that losing the highlight would show.
    await page.eval(`[].slice.call(document.querySelectorAll('.settings .btn--primary'))[0].focus()`)
    await page.key('Enter')
    await until('the request', () => page.eval('!!window.asked'))
    assert.deepEqual(await page.eval('window.asked'), { ipkUrl: release.webos.url, ipkHash: release.webos.sha256, subscribe: true })
    await page.eval(`void window.answer({ statusText: 'Downloading…', progress: 41.6 })`)
    await until('the progress', async () => (await button(page)) === 'Downloading 42%')
    assert.match(await page.eval('document.activeElement.innerText'), /Downloading/, 'the highlight stays on the button')
    await shot('downloading')
    await page.eval(`void window.answer({ returnValue: false, errorText: 'Invalid file checksum' })`)
    await until('the reason', async () => /couldn't install the update. Coax is unchanged/.test(await text(page, '.settings')))
    assert.equal(await button(page), 'Update now', 'and another try')
    assert.equal(await page.eval('document.activeElement.innerText.trim()'), 'Update now', 'with the highlight still on it')
  },

  async 'a very large playlist'({ page, mock, note, app }) {
    // One lost byte in 11 MB fails the download, as it should.
    if (app.link) mock.url = app.link(mock)
    await firstRun(page)
    await fill(page, 'Name', 'Bulk')
    await fill(page, 'Playlist link', `${mock.url}/harbour/${KEY}/playlist.m3u?extra=100000`)
    await fill(page, 'Guide link', `${mock.url}/harbour/${KEY}/epg.xml`)
    const started = Date.now()
    await press(page, 'Add source')
    await until('Home', () => has(page, '.home .card'), 60000)
    note(`100,016 channels loaded in ${Date.now() - started} ms`)
    await press(page, 'Channels', '.header')
    await until('the count', async () => /100,016/.test(await text(page, '.side')))
    await page.eval(`(() => { const g = document.querySelector('.grid'); g.scrollTop = g.scrollHeight / 2 })()`)
    await until('cards halfway down', async () => /Bulk channel \d{5}/.test(await text(page, '.grid')))
    assert.ok((await count(page, '.grid .card')) < 80, 'only nearby cards exist')
    await openSearch(page)
    await page.type('bulk channel 99')
    const typed = Date.now()
    await until('results', async () => /Bulk channel 99/.test(await text(page, '.search__results')))
    note(`search answered in ${Date.now() - typed} ms`)
  },
}
