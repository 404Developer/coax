// A pretend IPTV provider for development and tests. Fictional channels, real
// MPEG-TS and HLS, and connection limits enforced the way services do it.
//
//   npm run mock            http://127.0.0.1:8787
//
// Sources to add in Coax:
//   M3U     http://127.0.0.1:8787/harbour/demo-key-123456/playlist.m3u    (2 streams)
//           http://127.0.0.1:8787/harbour/demo-key-123456/epg.xml
//   Xtream  http://127.0.0.1:8787  user "lane"  password "lane-pass-789"  (1 stream)
//
// Test controls: /stats, /reset, /control?provider=harbour&elsewhere=1 (streams
// other devices are using, &limit=8 to allow more, &ends=3 for a plan that ends in 3 days, &long for long titles, &spoil for
// streams that arrive in a state, or &spoil=clocks or &spoil=bytes for half of that, &cut to end
// every stream that is open or &cut=quiet to stop sending, &down=3 to answer the next three
// tries with an error, &upkeep for a source that is down for maintenance, &hiccups=4,3,6 to hold everything back for that many seconds in turn, one every 9 seconds, with &late never to make up for it, with &spare to leave the HLS form of each link working), /harbour/<key>/playlist.m3u?extra=40000 (scale).
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const cache = join(here, '../../target/mock')
const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST ?? '127.0.0.1'
const cors = !process.argv.includes('--no-cors')
const KEY = 'demo-key-123456'
const PASS = 'lane-pass-789'
/** Everything is a page that says so, for everyone. */
let upkeep = false

const channels = [
  { id: 101, name: 'UK: Meridian One HD', group: 'Entertainment', art: 'highlands', category: 'Nature & Wildlife', shows: [['Wild Highlands', 'An immersive journey across the untamed ridges and lochs of the Scottish Highlands, exploring rare wildlife and ancient pine forests.', 60, 'highlands'], ['The Night Sky', 'What to look for overhead this month, from meteor showers to a rare planetary line-up.', 60, 'dusk'], ['Ridge Walkers', 'Two hikers take the long way across the country.', 90, 'ridge']] },
  { id: 102, name: 'UK: Harbour News', group: 'News', art: 'news', category: 'News', shows: [['The Evening Brief', 'The day’s stories from the harbour and beyond.', 30, 'news'], ['Coastal Focus', 'Reports from the towns along the shore.', 30, 'news'], ['Global Update', 'Headlines from around the world.', 40, 'news']] },
  { id: 103, name: 'UK: Cinema Lane FHD', group: 'Films', art: 'platform', category: 'Movie', shows: [['The Long Platform', 'A night porter finds a suitcase that belongs to someone who hasn’t arrived yet.', 110, 'platform'], ['Moonlit Horizon', 'Two strangers share the last ferry of the season.', 95, 'dusk']] },
  { id: 104, name: 'UK: Northline Sport', group: 'Sport', art: 'match', category: 'Sports', shows: [['Saturday Night Football', 'Live coverage as the two sides meet under the lights for a place in the final.', 135, 'match'], ['Late Kick-Off', 'Highlights and reaction from the evening’s matches.', 60, 'stadium'], ['High-Speed Rally Highlights', 'The best of the weekend’s stages.', 90, null]] },
  { id: 105, name: 'UK: Little Acorns', group: 'Kids', art: 'ridge', category: 'Kids', shows: [['Meadow Tales', 'Stories from the long grass.', 30, null], ['Burrow Buddies', 'The badgers build a bridge.', 30, null], ['Woodland Crafts', 'Make an owl from three leaves.', 30, null]] },
  { id: 106, name: 'UK: Retro Reel', group: 'Entertainment', art: 'testcard', category: 'Entertainment', shows: [['Test Card Tales', 'The stories behind the pictures that filled the gaps.', 60, 'testcard'], ['Vintage Chronicles', 'A look back at the shows everyone remembers differently.', 60, null]] },
  { id: 107, name: 'UK: Northline Extra', group: 'Sport', art: 'stadium', category: 'Sports', shows: [['Stadium Stories', 'How a small ground became the heart of a town.', 45, 'stadium'], ['Matchday Live', 'Build-up, team news and talking points.', 75, 'match']] },
  { id: 108, name: 'UK: Tideway 24', group: 'News', art: 'dusk', category: 'News', shows: [['Tideway at Night', 'Rolling news through the night.', 120, 'dusk']] },
  { id: 201, name: 'Check: Dolby Digital audio', group: 'Format checks', art: 'match', codec: 'ac3' },
  { id: 202, name: 'Check: HEVC video', group: 'Format checks', art: 'highlands', codec: 'hevc' },
  { id: 203, name: 'Check: MPEG-2 video', group: 'Format checks', art: 'platform', codec: 'mpeg2' },
  { id: 204, name: 'Check: HLS', group: 'Format checks', art: 'news', codec: 'hls' },
  { id: 205, name: 'Check: missing channel', group: 'Format checks', fail: 404 },
  { id: 206, name: 'Check: drops after 6 seconds', group: 'Format checks', art: 'ridge', drop: 6000 },
  { id: 207, name: 'Check: sends nothing', group: 'Format checks', silent: true },
  { id: 208, name: 'Check: interlaced picture', group: 'Format checks', art: 'match', codec: 'halves' },
]
const lane = [
  { id: 301, name: 'Quarry FM TV', group: 'Music', art: 'dusk', category: 'Music', shows: [['Quiet Hours', 'Slow music for late evenings.', 120, 'dusk']] },
  { id: 302, name: 'Lantern Films', group: 'Films', art: 'platform', category: 'Movie', shows: [['Signal to Noise', 'A radio operator hears tomorrow’s forecast tonight.', 100, 'platform']] },
  { id: 303, name: 'Old Pier Sport', group: 'Sport', art: 'stadium', category: 'Sports', shows: [['Pier Cup Final', 'The smallest trophy in the league, and the loudest crowd.', 120, 'stadium']] },
]
const providers = {
  harbour: { limit: 2, down: 0, open: new Set(), elsewhere: 0, peak: 0, rejected: 0, total: 0, channels },
  lane: { limit: 1, down: 0, open: new Set(), elsewhere: 0, peak: 0, rejected: 0, total: 0, channels: lane },
}

// ---- media -----------------------------------------------------------------

const ENCODE = {
  h264: ['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-g', '50', '-c:a', 'aac', '-b:a', '128k'],
  ac3: ['-c:v', 'libx264', '-preset', 'veryfast', '-g', '50', '-c:a', 'ac3', '-b:a', '192k'],
  hevc: ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:keyint=50', '-c:a', 'aac'],
  // 50 pictures a second, sent as 25 with two halves each, top first.
  halves: ['-c:v', 'libx264', '-preset', 'veryfast', '-flags', '+ildct+ilme', '-x264-params', 'tff=1', '-b:v', '8M', '-g', '50', '-c:a', 'aac', '-b:a', '128k'],
  mpeg2: ['-c:v', 'mpeg2video', '-b:v', '5M', '-g', '12', '-c:a', 'mp2', '-b:a', '192k'],
}

function clip(channel) {
  const codec = ENCODE[channel.codec] ? channel.codec : 'h264'
  const file = join(cache, `${channel.art}-${codec}.ts`)
  if (!existsSync(file)) {
    mkdirSync(cache, { recursive: true })
    const picture = codec === 'halves'
      ? '[0:v]scale=1920:1080,fps=50,scroll=horizontal=0.005,tinterlace=interleave_top,format=yuv420p[v]'
      : `[0:v]scale=2560:-2,zoompan=z='1.05+0.05*sin(on/60)':x='iw*0.05*(1+sin(on/80))':y='ih*0.03':d=1:s=1280x720:fps=25,format=yuv420p[v]`
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-loop', '1', '-framerate', '25', '-i', join(here, 'art', `${channel.art}.jpg`),
      '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000',
      '-filter_complex', `${picture};[1:a]volume=0.05[a]`,
      '-map', '[v]', '-map', '[a]', '-t', '20', ...ENCODE[codec], '-f', 'mpegts', file], { stdio: 'inherit' })
  }
  return file
}

/** What some sources do to a stream: sound on a clock 40 seconds behind the
 *  picture's and falling further, and a few bytes missing every 4 seconds. */
function spoiler(what) {
  const started = Date.now()
  let rest = Buffer.alloc(0), slips = 0
  return new Transform({
    transform(chunk, _, done) {
      rest = Buffer.concat([rest, chunk])
      const out = Buffer.from(rest.subarray(0, rest.length - (rest.length % 188)))
      rest = rest.subarray(out.length)
      const passed = Math.floor((Date.now() - started) / 4000)
      for (let at = 0; what !== 'bytes' && at < out.length; at += 188) {
        const body = at + 4 + (out[at + 3] & 0x20 ? 1 + out[at + 4] : 0)
        // The start of a piece of sound that carries a time.
        if (!(out[at + 1] & 0x40) || body + 14 > at + 188 || out.readUIntBE(body, 3) !== 1 || (out[body + 3] & 0xe0) !== 0xc0 || !(out[body + 7] & 0x80)) continue
        const b = out.subarray(body + 9)
        const time = ((b[0] >> 1) & 7) * 2 ** 30 + (b[1] << 22) + ((b[2] >> 1) << 15) + (b[3] << 7) + (b[4] >> 1)
        const said = (time - (40 + 5 * Math.floor(passed / 2)) * 90000 + 2 ** 33) % 2 ** 33
        b[0] = (b[0] & 0xf1) | (Math.floor(said / 2 ** 30) << 1)
        b[1] = Math.floor(said / 2 ** 22) & 0xff
        b[2] = (b[2] & 1) | ((Math.floor(said / 2 ** 15) & 0x7f) << 1)
        b[3] = Math.floor(said / 2 ** 7) & 0xff
        b[4] = (b[4] & 1) | ((said % 128) << 1)
      }
      if (what === 'clocks' || passed <= slips || out.length < 400) return done(null, out)
      slips = passed
      done(null, Buffer.concat([out.subarray(0, 200), out.subarray(257)]))
    },
  })
}

/** Sends nothing for a while now and then, and then all of it at once. */
function hiccuper(lengths) {
  let held = null, turn = 0, letGo
  const beat = setInterval(() => {
    held ??= []
    clearTimeout(letGo)
    letGo = setTimeout(() => {
      const all = held
      held = null
      if (all.length && !stream.destroyed && !stream.writableEnded) stream.push(Buffer.concat(all))
    }, lengths[turn++ % lengths.length] * 1000)
  }, 9000)
  const stop = () => { clearInterval(beat); clearTimeout(letGo) }
  const stream = new Transform({
    transform(chunk, _, done) { if (held) { held.push(chunk); done() } else done(null, chunk) },
    flush(done) { stop(); done() },
    destroy(error, done) { stop(); done(error) },
  })
  return stream
}

/** The same, but everything after a gap stays that much later. */
function dawdler(lengths) {
  let late = 0, turn = 0
  const waiting = new Set()
  const beat = setInterval(() => { late += lengths[turn++ % lengths.length] * 1000 }, 9000)
  const stop = () => { clearInterval(beat); waiting.forEach(clearTimeout) }
  const stream = new Transform({
    transform(chunk, _, done) {
      const timer = setTimeout(() => { waiting.delete(timer); if (!stream.destroyed && !stream.writableEnded) stream.push(chunk) }, late)
      waiting.add(timer)
      done()
    },
    flush(done) { stop(); done() },
    destroy(error, done) { stop(); done(error) },
  })
  return stream
}

function play(channel, response, release, { spoil, hiccups, late }, token) {
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-readrate', '1', '-readrate_initial_burst', '3', '-stream_loop', '-1', '-i', clip(channel), '-map', '0', '-c', 'copy', '-f', 'mpegts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] })
  // Deliberately mislabelled, as real services do.
  response.writeHead(200, { 'Content-Type': 'video/mp4' })
  if (hiccups) ffmpeg.stdout.pipe((late ? dawdler : hiccuper)(hiccups)).pipe(response)
  else if (spoil) ffmpeg.stdout.pipe(spoiler(spoil)).pipe(response)
  else ffmpeg.stdout.pipe(response)
  const timer = channel.drop && setTimeout(() => ffmpeg.kill(), channel.drop)
  const done = () => { clearTimeout(timer); ffmpeg.kill(); release() }
  token.cut = (how) => {
    if (how !== 'quiet') return ffmpeg.kill()
    ffmpeg.stdout.unpipe()
    ffmpeg.stdout.resume()
  }
  response.on('close', done)
}

let hls
function hlsFile(channel, name) {
  // Several mocks may run at once.
  const dir = join(cache, `hls-${process.pid}`)
  if (!hls) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    hls = spawn('ffmpeg', ['-v', 'error', '-re', '-stream_loop', '-1', '-i', clip({ ...channel, codec: 'h264' }), '-c', 'copy', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '6', '-hls_flags', 'delete_segments', join(dir, 'index.m3u8')], { stdio: 'ignore' })
  }
  return join(dir, name)
}

// ---- listings ----------------------------------------------------------------

const xml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
const svg = (channel) => {
  const words = channel.name.replace(/^\w+: /, '').replace(/ F?HD$/, '').split(' ')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><g fill="#F4EDE4" font-family="Outfit,Segoe UI,sans-serif" font-weight="700" text-anchor="middle">${words.map((w, i) => `<text x="160" y="${100 + (i - (words.length - 1) / 2) * 44}" font-size="44">${xml(w)}</text>`).join('')}</g></svg>`
}

function playlist(base, name, user, pass, extra = 0) {
  const p = providers[name]
  const lines = ['#EXTM3U']
  for (const c of p.channels) {
    const tvg = c.shows ? `${name}.${c.id}.uk` : ''
    // Two channels test logo fallbacks.
    const logo = [105, 107].includes(c.id) ? `${base}/logo/missing.svg` : `${base}/logo/${c.id}.svg`
    lines.push(`#EXTINF:-1 tvg-id="${tvg}" tvg-chno="${c.id}" tvg-logo="${c.shows ? logo : ''}" group-title="${c.group}",${c.name}`)
    lines.push(c.codec === 'hls' ? `${base}/hls/${user}/${pass}/${c.id}/index.m3u8` : `${base}/${user}/${pass}/${c.id}`)
  }
  for (let i = 0; i < extra; i++) {
    lines.push(`#EXTINF:-1 tvg-id="" group-title="Bulk ${i % 120}",Bulk channel ${i}`, `${base}/${user}/${pass}/${900000 + i}`)
  }
  return lines.join('\n') + '\n'
}

function guide(base, name) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv generator-info-name="coax-mock">']
  const listed = providers[name].channels.filter((c) => c.shows)
  for (const c of listed) out.push(`<channel id="${name}.${c.id}.uk"><display-name>${xml(c.name)}</display-name></channel>`)
  const day = 86_400_000
  for (const c of listed) {
    // Starts 40 minutes into the first show, so something is always mid-way.
    let at = Math.floor(Date.now() / 1_800_000) * 1_800_000 - 30 * 60_000
    for (let i = 0; at < Date.now() + 3 * day; i++) {
      let [title, desc, minutes, art] = c.shows[i % c.shows.length]
      if (providers[name].long) [title, desc] = [`${title} and the Extraordinary Voyage of the Lighthouse Keeper`, `${desc} ${desc} ${desc}`]
      const icon = art ? `<icon src="${base}/art/${art}.jpg"/>` : ''
      out.push(`<programme start="${stamp(at)}" stop="${stamp(at + minutes * 60_000)}" channel="${name}.${c.id}.uk"><title>${xml(title)}</title><desc>${xml(desc)}</desc><category>${xml(c.category)}</category>${icon}<episode-num system="xmltv_ns">0.${i % 12}.</episode-num></programme>`)
      at += minutes * 60_000
    }
  }
  out.push('</tv>')
  return out.join('\n')
}

// ---- server --------------------------------------------------------------------

createServer((request, response) => {
  const base = `http://${request.headers.host}`
  const url = new URL(request.url, base)
  const parts = url.pathname.split('/').filter(Boolean)
  // Guide hosts often forbid other origins; stream hosts rarely do.
  const listing = /\.(m3u|xml|php)$/.test(url.pathname)
  if (cors || !listing) response.setHeader('Access-Control-Allow-Origin', '*')
  const send = (type, body, status = 200) => { response.writeHead(status, { 'Content-Type': type }); response.end(body) }
  const deny = (status, text) => send('text/plain', text, status)

  if (parts[0] === 'stats') {
    return send('application/json', JSON.stringify(Object.fromEntries(Object.entries(providers).map(([k, p]) => [k, { open: p.open.size, peak: p.peak, rejected: p.rejected, total: p.total }]))))
  }
  if (parts[0] === 'reset') {
    for (const p of Object.values(providers)) Object.assign(p, { elsewhere: 0, spoil: false, hiccups: null, late: false, down: 0, spare: false, peak: p.open.size, rejected: 0, total: 0 })
    return send('text/plain', 'ok')
  }
  if (parts[0] === 'control') {
    const p = providers[url.searchParams.get('provider')]
    p.elsewhere = Number(url.searchParams.get('elsewhere') ?? 0)
    p.long = url.searchParams.has('long')
    p.spoil = url.searchParams.has('spoil') && (url.searchParams.get('spoil') || 'all')
    p.late = url.searchParams.has('late')
    p.hiccups = url.searchParams.get('hiccups')?.split(',').map(Number)
    p.down = Number(url.searchParams.get('down') ?? 0)
    upkeep = url.searchParams.has('upkeep')
    p.spare = url.searchParams.has('spare')
    if (url.searchParams.has('cut')) p.open.forEach((stream) => stream.cut?.(url.searchParams.get('cut')))
    if (url.searchParams.has('limit')) p.limit = Number(url.searchParams.get('limit'))
    if (url.searchParams.has('ends')) p.ends = Number(url.searchParams.get('ends'))
    return send('text/plain', 'ok')
  }
  if (parts[0] === 'art') {
    const file = join(here, 'art', parts[1].replace(/[^\w.]/g, ''))
    return existsSync(file) ? send('image/jpeg', readFileSync(file)) : deny(404, 'no art')
  }
  if (upkeep) return send('text/html', '<!DOCTYPE html><title>Maintenance in Progress</title><h1>We’ll be right back</h1>', 503)
  if (parts[0] === 'logo') {
    const channel = [...channels, ...lane].find((c) => `${c.id}.svg` === parts[1])
    return channel ? send('image/svg+xml', svg(channel)) : deny(404, 'no logo')
  }
  if (parts[0] === 'harbour') {
    if (parts[1] !== KEY) return deny(403, 'Invalid key')
    if (parts[2] === 'playlist.m3u') return send('audio/x-mpegurl', playlist(base, 'harbour', 'harbour', KEY, Number(url.searchParams.get('extra') ?? 0)))
    // Compressed without saying so, like many guide hosts.
    if (parts[2] === 'epg.xml') return send('application/octet-stream', gzipSync(guide(base, 'harbour')))
  }
  if (parts[0] === 'get.php' || parts[0] === 'xmltv.php') {
    if (url.searchParams.get('username') !== 'lane' || url.searchParams.get('password') !== PASS) return deny(401, 'Bad login')
    return parts[0] === 'get.php' ? send('audio/x-mpegurl', playlist(base, 'lane', 'lane', PASS)) : send('application/xml', guide(base, 'lane'))
  }
  // Both logins are known here, as on a real panel, however the playlist was fetched.
  if (parts[0] === 'player_api.php') {
    const [user, pass] = [url.searchParams.get('username'), url.searchParams.get('password')]
    const p = pass === { lane: PASS, harbour: KEY }[user] && providers[user]
    if (!p) return send('application/json', JSON.stringify({ user_info: { auth: 0 } }))
    const ends = Math.floor(Date.now() / 1000) + (p.ends ?? 90) * 86_400
    return send('application/json', JSON.stringify({
      user_info: { username: user, password: pass, auth: 1, status: ends > Date.now() / 1000 ? 'Active' : 'Expired', exp_date: String(ends), is_trial: '0', active_cons: String(p.open.size + p.elsewhere), max_connections: String(p.limit) },
      server_info: { url: '127.0.0.1', port: String(port), timezone: 'UTC' },
    }))
  }
  if (parts[0] === 'hls') {
    const channel = channels.find((c) => c.id === Number(parts[3]))
    if (!channel || parts[2] !== KEY) return deny(403, 'Invalid key')
    const file = hlsFile(channel, parts[4].replace(/[^\w.]/g, ''))
    const started = Date.now()
    const wait = () => {
      if (existsSync(file)) return send(file.endsWith('m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t', readFileSync(file))
      Date.now() - started > 8000 ? deny(404, 'no segment') : setTimeout(wait, 200)
    }
    return wait()
  }
  // The other form of a link, as most services offer it.
  if (parts[0] === 'live' && parts[1] === 'harbour' && parts[3]?.endsWith('.m3u8')) {
    const p = providers.harbour
    if (parts[2] !== KEY) return deny(403, 'Invalid login')
    if (p.down > 0 && !p.spare) { p.down--; return deny(503, 'Try later') }
    response.writeHead(302, { Location: `${base}/hls/harbour/${KEY}/204/index.m3u8` })
    return response.end()
  }
  const provider = providers[parts[0]]
  if (provider && parts.length === 3) {
    if (parts[1] !== (parts[0] === 'lane' ? PASS : KEY)) return deny(403, 'Invalid login')
    // First hop redirects, as load balancers do.
    if (!url.searchParams.has('edge')) {
      response.writeHead(302, { Location: `${base}${url.pathname}?edge=1` })
      return response.end()
    }
    if (provider.down > 0) { provider.down--; return deny(503, 'Try later') }
    const channel = provider.channels.find((c) => c.id === Number(parts[2]))
    if (!channel || channel.fail) return deny(channel?.fail ?? 404, 'No such stream')
    if (provider.open.size + provider.elsewhere >= provider.limit) {
      provider.rejected++
      return deny(403, 'Max connections reached')
    }
    const token = {}
    provider.open.add(token)
    provider.total++
    provider.peak = Math.max(provider.peak, provider.open.size)
    const release = () => provider.open.delete(token)
    if (channel.silent) {
      response.writeHead(200, { 'Content-Type': 'video/mp2t' })
      response.flushHeaders()
      return response.on('close', release)
    }
    return play(channel, response, release, provider, token)
  }
  deny(404, 'Not found')
}).listen(port, host, () => {
  for (const c of [...channels, ...lane]) if (c.art) clip(c)
  console.log(`Mock provider ready on http://${host}:${port}`)
})

process.on('exit', () => {
  hls?.kill()
  try { rmSync(join(cache, `hls-${process.pid}`), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* cleared with target/ */ }
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit())
