// Fetches playlists and guides for the page, which may not read other origins
// or set a user agent on every webOS version. Runs on the TV's Node.js, which
// is as old as 8.12, so the syntax stays plain.
const http = require('http')
const https = require('https')
const crypto = require('crypto')
const zlib = require('zlib')
const { URL } = require('url')
const pairing = require('./pair')
const tidy = require('./tidy')

/** As in the desktop apps' proxy.rs. */
const PATIENCE = {
  /** Silence that counts as a dead stream. Some sources send a piece every few seconds. */
  quiet: 10000,
  /** Pauses before joining a source again that broke off. */
  rejoin: [1000, 2000, 4000],
  /** Good data for this long makes the next break a new one. */
  settled: 15000,
}

const nothing = () => ''

function relay(pairPort, patience = PATIENCE) {
  // Only a page that was told the key can use the relay.
  const key = crypto.randomBytes(16).toString('hex')

  function get(address, headers, hops, done) {
    let target
    try {
      target = new URL(address)
    } catch (error) {
      return done(error)
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return done(new Error('Unsupported link'))
    const client = target.protocol === 'https:' ? https : http
    let answered = false
    const request = client.get(
      {
        protocol: target.protocol,
        hostname: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port || undefined,
        path: target.pathname + target.search,
        headers: Object.assign({ 'Accept-Encoding': 'gzip' }, headers),
      },
      (reply) => {
        const status = reply.statusCode
        answered = true
        if (status >= 300 && status < 400 && reply.headers.location && hops > 0) {
          reply.resume()
          return get(new URL(reply.headers.location, target).href, headers, hops - 1, done)
        }
        done(null, reply, request)
      }
    )
    request.setTimeout(30000, () => request.abort())
    // Later on, the reply says so itself.
    request.on('error', (error) => answered || done(error))
  }

  /**
   * Passes on a live stream. When the source breaks off it is joined again, one
   * connection at a time, so that the TV's player only sees a pause. A source
   * that refuses isn't asked again: the page decides about that.
   */
  function follow(link, answer, repair, reply, request) {
    let tries = 0
    let since = 0
    let heard = 0
    let full = false
    let gone = false
    let timer = null
    let leave = null

    const finish = () => {
      clearInterval(watch)
      repair.end()
    }
    const again = () => {
      const pause = patience.rejoin[tries++]
      if (!pause) return finish()
      timer = setTimeout(() => {
        get(link.url, link.headers, 8, (error, next, by) => {
          if (gone) return by && by.abort()
          if (error) return again()
          link.status = next.statusCode
          if (link.status >= 200 && link.status < 300) {
            link.joins++
            repair.write(tidy.JOINED)
            return take(next, by)
          }
          next.resume()
          by.abort()
          if (link.status >= 500 || link.status === 404) again()
          else finish()
        })
      }, pause)
    }
    const take = (next, by) => {
      let over = false
      request = by
      since = heard = Date.now()
      // A paused player stops reading, and that is no reason to hang up.
      by.setTimeout(0)
      leave = () => {
        if (over || gone) return
        over = true
        by.abort()
        if (Date.now() - since > patience.settled) tries = 0
        if (repair.transport()) again()
        else finish()
      }
      next.on('data', (part) => {
        if (over || gone) return
        heard = Date.now()
        if (repair.write(part)) return
        full = true
        next.pause()
        repair.once('drain', () => {
          full = false
          heard = Date.now()
          next.resume()
        })
      })
      // Newer versions report a broken stream as an error, older ones only as aborted.
      for (const end of ['end', 'aborted', 'error']) next.on(end, leave)
    }
    const watch = setInterval(() => {
      if (!full && Date.now() - heard > patience.quiet) leave()
    }, patience.quiet / 10)
    answer.on('close', () => {
      gone = true
      clearInterval(watch)
      clearTimeout(timer)
      request.abort()
      repair.destroy()
    })
    repair.pipe(answer)
    take(reply, request)
  }

  // Links are exchanged for random ids, so no private link is ever part of an
  // address that the web engine, the player or a log might keep.
  const links = new Map()
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }

  function read(ask, answer, use) {
    let body = ''
    ask.setEncoding('utf8')
    ask.on('data', (part) => {
      body += part
      if (body.length > 65536) ask.destroy()
    })
    ask.on('end', () => {
      let data
      try {
        data = JSON.parse(body)
      } catch (error) {
        answer.writeHead(400, cors)
        return answer.end()
      }
      use(data)
    })
  }

  function register(ask, answer) {
    read(ask, answer, (link) => {
      const id = crypto.randomBytes(16).toString('hex')
      links.set(id, { url: String(link.url || ''), headers: link.headers || {}, type: link.type || 'application/octet-stream', status: 0, said: nothing, joins: 0 })
      if (links.size > 40) links.delete(links.keys().next().value)
      answer.writeHead(200, cors)
      answer.end(id)
    })
  }

  // The page listens to one stream of events, and pairing or giving lasts as long as it does.
  let page = null
  const pair = pairing((event) => page && page.write(`data: ${JSON.stringify(event)}\n\n`), pairPort)

  function pairEvents(ask, answer, giving) {
    if (page) page.end()
    page = answer
    // Node drops connections that are quiet for two minutes.
    ask.socket.setTimeout(0)
    answer.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream' }, cors))
    answer.write(':\n\n')
    pair.start(giving)
    answer.on('close', () => {
      if (page !== answer) return
      page = null
      pair.stop()
    })
  }

  function pairSay(ask, answer) {
    read(ask, answer, (say) => {
      if (say.open) pair.open(say.id, String(say.open.address), Number(say.open.port))
      if (say.line) pair.send(say.id, String(say.line))
      if (say.close) pair.close(say.id)
      answer.writeHead(200, cors)
      answer.end()
    })
  }

  /** Keeps the start of what a source says when it refuses: that can be the reason. */
  function note(link, reply) {
    const heard = []
    let size = 0
    link.said = () => {
      const all = Buffer.concat(heard)
      try {
        return (reply.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(all, { finishFlush: zlib.constants.Z_SYNC_FLUSH }) : all).toString()
      } catch (error) {
        return ''
      }
    }
    reply.on('data', (part) => {
      if (size < 2048) heard.push(part)
      size += part.length
    })
  }

  const server = http.createServer((ask, answer) => {
    const parts = ask.url.split('?')[0].split('/')
    const refuse = (status) => {
      if (!answer.headersSent) answer.writeHead(status, cors)
      answer.end()
    }
    if (parts[1] !== key) return refuse(404)
    if (parts[2] === 'pair') return ask.method === 'POST' ? pairSay(ask, answer) : pairEvents(ask, answer, parts[3] === 'give')
    if (ask.method === 'POST') return register(ask, answer)
    const link = links.get(parts[2])
    if (!link) return refuse(404)
    if (parts[3] === 'status') {
      answer.writeHead(200, cors)
      return answer.end(JSON.stringify({ status: link.status, said: link.said() }))
    }
    if (parts[3] === 'facts') {
      answer.writeHead(200, cors)
      return answer.end(JSON.stringify({ joins: link.joins }))
    }
    get(link.url, link.headers, 8, (error, reply, request) => {
      if (error || !reply) return refuse(502)
      link.status = reply.statusCode
      link.said = nothing
      if (link.status >= 400) note(link, reply)
      // Compressed data is passed on as it is; the core unpacks it.
      answer.writeHead(reply.statusCode, Object.assign({ 'Content-Type': link.type }, cors))
      const repair = link.type === 'video/mp2t' && link.status === 200 ? tidy() : null
      if (repair) return follow(link, answer, repair, reply, request)
      reply.pipe(answer)
      reply.on('aborted', () => answer.destroy())
      reply.on('error', () => answer.destroy())
      answer.on('close', () => request.abort())
    })
  })
  return { key, server }
}

module.exports = relay
