// Fetches playlists and guides for the page, which may not read other origins
// or set a user agent on every webOS version. Runs on the TV's Node.js, which
// is as old as 8.12, so the syntax stays plain.
const http = require('http')
const https = require('https')
const crypto = require('crypto')
const { URL } = require('url')

function relay() {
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

  const server = http.createServer((ask, answer) => {
    const url = new URL(ask.url, 'http://localhost')
    const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
    const refuse = (status) => {
      if (!answer.headersSent) answer.writeHead(status, cors)
      answer.end()
    }
    if (url.pathname !== '/' + key) return refuse(404)
    let headers = {}
    try {
      headers = JSON.parse(url.searchParams.get('h') || '{}')
    } catch (error) {
      return refuse(400)
    }
    get(url.searchParams.get('u') || '', headers, 8, (error, reply, request) => {
      if (error || !reply) return refuse(502)
      // Compressed data is passed on as it is; the core unpacks it.
      answer.writeHead(reply.statusCode, Object.assign({ 'Content-Type': 'application/octet-stream' }, cors))
      reply.pipe(answer)
      // Newer versions report a broken stream as an error, older ones only this.
      reply.on('aborted', () => answer.destroy())
      reply.on('error', () => answer.destroy())
      answer.on('close', () => request.abort())
    })
  })
  return { key, server }
}

module.exports = relay
