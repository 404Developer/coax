// Fetches playlists and guides for the page, which may not read other origins
// or set a user agent on every webOS version. Runs on the TV's Node.js, which
// is as old as 8.12, so the syntax stays plain.
const http = require('http')
const https = require('https')
const crypto = require('crypto')
const { URL } = require('url')
const pairing = require('./pair')
const tidy = require('./tidy')

function relay(pairPort) {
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
        if (status >= 300 && status < 400 && reply.headers.location && hops > 0) {
          reply.resume()
          return get(new URL(reply.headers.location, target).href, headers, hops - 1, done)
        }
        done(null, reply, request)
      }
    )
    request.setTimeout(30000, () => request.abort())
    request.on('error', done)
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
      links.set(id, { url: String(link.url || ''), headers: link.headers || {}, type: link.type || 'application/octet-stream', status: 0 })
      if (links.size > 40) links.delete(links.keys().next().value)
      answer.writeHead(200, cors)
      answer.end(id)
    })
  }

  // The page listens to one stream of events, and pairing lasts as long as it does.
  let page = null
  const pair = pairing((event) => page && page.write(`data: ${JSON.stringify(event)}\n\n`), pairPort)

  function pairEvents(ask, answer) {
    if (page) page.end()
    page = answer
    // Node drops connections that are quiet for two minutes.
    ask.socket.setTimeout(0)
    answer.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream' }, cors))
    answer.write(':\n\n')
    pair.start()
    answer.on('close', () => {
      if (page !== answer) return
      page = null
      pair.stop()
    })
  }

  function pairSay(ask, answer) {
    read(ask, answer, (say) => {
      if (say.line) pair.send(say.id, String(say.line))
      if (say.close) pair.close(say.id)
      answer.writeHead(200, cors)
      answer.end()
    })
  }

  const server = http.createServer((ask, answer) => {
    const parts = ask.url.split('?')[0].split('/')
    const refuse = (status) => {
      if (!answer.headersSent) answer.writeHead(status, cors)
      answer.end()
    }
    if (parts[1] !== key) return refuse(404)
    if (parts[2] === 'pair') return ask.method === 'POST' ? pairSay(ask, answer) : pairEvents(ask, answer)
    if (ask.method === 'POST') return register(ask, answer)
    const link = links.get(parts[2])
    if (!link) return refuse(404)
    if (parts[3] === 'status') {
      answer.writeHead(200, cors)
      return answer.end(String(link.status))
    }
    get(link.url, link.headers, 8, (error, reply, request) => {
      if (error || !reply) return refuse(502)
      link.status = reply.statusCode
      // Compressed data is passed on as it is; the core unpacks it.
      answer.writeHead(reply.statusCode, Object.assign({ 'Content-Type': link.type }, cors))
      const repair = link.type === 'video/mp2t' ? tidy() : null
      if (repair) reply.pipe(repair).pipe(answer)
      else reply.pipe(answer)
      // Newer versions report a broken stream as an error, older ones only this.
      reply.on('aborted', () => answer.destroy())
      reply.on('error', () => answer.destroy())
      answer.on('close', () => {
        request.abort()
        if (repair) repair.destroy()
      })
    })
  })
  return { key, server }
}

module.exports = relay
