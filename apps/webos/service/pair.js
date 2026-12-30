// Lets this TV and other devices on the same network find each other, and
// carries what the page says, as a page can't do either. Knows nothing of what
// is said: the page and its core do the pairing. Runs on Node.js 8.12, like relay.js.
const dgram = require('dgram')
const net = require('net')
const os = require('os')
const crypto = require('crypto')

// The same as in apps/desktop/src/near.rs and Pairing.kt.
const PORT = 26290
/** What a device with sources to give calls out, and what a computer that wants some does. */
const GIVING = 'coax-pair-1'
const WANTING = 'coax-take-1'
/** What other devices call this TV. The page says the same in ui/src/platform/webos.ts. */
const NAME = 'LG TV'
const LONGEST_LINE = 1024 * 1024
const MOST_CALLERS = 4
/** A caller that says nothing, or a code nobody types, for this long is dropped. */
const PATIENCE = 6 * 60 * 1000

/** Each network this TV is on: its own address there and everyone's. */
function networks() {
  const all = os.networkInterfaces()
  const found = []
  Object.keys(all).forEach((name) => all[name].forEach((at) => {
    if (at.internal || at.family !== 'IPv4' || at.address.startsWith('169.254.')) return
    const mask = at.netmask.split('.')
    found.push({ own: at.address, everyone: at.address.split('.').map((part, i) => part | (~mask[i] & 255)).join('.') })
  }))
  return found
}

/**
 * `tell` receives { type, id, line }: a `line` from a connection or its `close`,
 * and while giving also `from`, the address of a device that connected, `found`,
 * a device's address and answer, and `problem` without a network. Tests pass a
 * port, and then nothing leaves this computer.
 */
function pairing(tell, port) {
  const id = crypto.randomBytes(8).toString('hex')
  const callers = new Map()
  let next = 1
  let udp = null
  let server = null
  let calling = []
  let timer = null

  function carry(caller, socket) {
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

  function rest() {
    if (udp) udp.close()
    if (server) server.close()
    udp = server = null
  }

  function stop() {
    rest()
    clearInterval(timer)
    calling.forEach((socket) => socket.close())
    calling = []
    callers.forEach((socket) => socket.destroy())
    callers.clear()
  }

  /** Waits for others to call and connect. */
  function wait(giving) {
    const call = giving ? WANTING : GIVING
    const listening = (server = net.createServer((socket) => {
      if (callers.size >= MOST_CALLERS) return socket.destroy()
      const caller = next++
      if (giving) tell({ type: 'from', id: caller, line: socket.remoteAddress })
      carry(caller, socket)
    }))
    server.on('error', rest)
    server.listen(0, '0.0.0.0', () => {
      if (server !== listening) return
      const answer = Buffer.from(JSON.stringify({ coax: call, id, name: NAME, port: server.address().port }))
      const socket = (udp = dgram.createSocket({ type: 'udp4', reuseAddr: !giving }))
      // Another program has the port. Calling out still works.
      socket.on('error', () => { if (udp === socket) rest() })
      socket.on('message', (data, from) => {
        if (data.toString() === call) socket.send(answer, from.port, from.address, () => {})
      })
      socket.bind(port || PORT)
    })
  }

  /** Calls out on every network once a second, and passes on who answers. */
  function callOut() {
    const reach = port ? [{ own: '127.0.0.1', everyone: '127.0.0.1' }] : networks()
    if (!reach.length) return tell({ type: 'problem', id: 0 })
    const ready = []
    const call = () => ready.forEach((at) => at.socket.send(GIVING, port || PORT, at.everyone, () => {}))
    timer = setInterval(call, 1000)
    calling = reach.map((at) => {
      const socket = dgram.createSocket('udp4')
      // That network has just gone.
      socket.on('error', () => {})
      socket.on('message', (data, from) => tell({ type: 'found', id: 0, line: `${from.address} ${data}` }))
      socket.bind(0, at.own, () => {
        if (calling.indexOf(socket) < 0) return
        socket.setBroadcast(true)
        ready.push({ socket, everyone: at.everyone })
        call()
      })
      return socket
    })
  }

  return {
    /** Lets others give sources to this TV or, when `giving`, looks for devices to give some to. */
    start(giving) {
      stop()
      wait(giving)
      if (giving) callOut()
    },
    stop,
    /** Connects to a device that was found. The page picks the number. */
    open(caller, address, at) {
      if (!calling.length || !net.isIPv4(address)) return tell({ type: 'close', id: caller })
      carry(caller, net.connect(at, address))
    },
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
