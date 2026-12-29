// Lets a computer on the same network find this TV and talk to the page, which
// can't listen for anything itself. Knows nothing of what is said: the page and
// its core do the pairing. Runs on Node.js 8.12, like relay.js.
const dgram = require('dgram')
const net = require('net')
const crypto = require('crypto')

// The same as in apps/desktop/src/pair.rs and Pairing.kt.
const PORT = 26290
const CALL = 'coax-pair-1'
const LONGEST_LINE = 1024 * 1024
const MOST_CALLERS = 4
/** A caller that says nothing, or a code nobody types, for this long is dropped. */
const PATIENCE = 6 * 60 * 1000

/** `tell` receives { type: 'line' | 'close', id, line }. */
function pairing(tell, port) {
  const id = crypto.randomBytes(8).toString('hex')
  const callers = new Map()
  let next = 1
  let udp = null
  let server = null

  function accept(socket) {
    if (callers.size >= MOST_CALLERS) return socket.destroy()
    const caller = next++
    let text = ''
    callers.set(caller, socket)
    socket.setEncoding('utf8')
    socket.setTimeout(PATIENCE, () => socket.destroy())
    socket.on('error', () => {})
    socket.on('data', (part) => {
      text += part
      const lines = text.split('\n')
      text = lines.pop()
      if (text.length > LONGEST_LINE) return socket.destroy()
      lines.forEach((line) => tell({ type: 'line', id: caller, line }))
    })
    socket.on('close', () => {
      if (callers.delete(caller)) tell({ type: 'close', id: caller })
    })
  }

  function stop() {
    if (udp) udp.close()
    if (server) server.close()
    udp = server = null
    callers.forEach((socket) => socket.destroy())
    callers.clear()
  }

  function start() {
    stop()
    const listening = (server = net.createServer(accept))
    server.on('error', stop)
    server.listen(0, '0.0.0.0', () => {
      if (server !== listening) return
      const answer = Buffer.from(JSON.stringify({ coax: CALL, id, name: 'LG TV', port: server.address().port }))
      const socket = (udp = dgram.createSocket({ type: 'udp4', reuseAddr: true }))
      socket.on('error', stop)
      socket.on('message', (data, from) => {
        if (data.toString() === CALL) socket.send(answer, from.port, from.address, () => {})
      })
      socket.bind(port || PORT)
    })
  }

  return {
    start,
    stop,
    send(caller, line) {
      const socket = callers.get(caller)
      if (socket) socket.write(line + '\n')
    },
    /** Anything already sent still arrives. */
    close(caller) {
      const socket = callers.get(caller)
      callers.delete(caller)
      if (socket) socket.end()
    },
  }
}

module.exports = pairing
