// Repairs a transport stream on its way to the TV's player, with the same code
// as the desktop apps: crates/coax-core/src/tstidy.rs. Without it, a source
// whose sound carries another clock than its picture plays without sound.
const fs = require('fs')
const path = require('path')
const { Transform } = require('stream')

const PACKET = 188
/** Enough to tell a transport stream from anything else. */
const HEAD = PACKET * 4

let core
function load() {
  if (core !== undefined) return core
  try {
    core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, 'core.wasm'))), {}).exports
  } catch (error) {
    // Channels still play, only unrepaired.
    core = null
  }
  return core
}

function isTransport(data) {
  for (let i = 0; i < PACKET && i + 2 * PACKET < data.length; i++) {
    if (data[i] === 0x47 && data[i + PACKET] === 0x47 && data[i + 2 * PACKET] === 0x47) return true
  }
  return false
}

/** Sent through with the data: what follows is from a new connection. */
const JOINED = Buffer.alloc(0)

function tidy() {
  const cx = load()
  if (!cx) return null
  let head = Buffer.alloc(0)
  let known = false
  let handle = 0

  function repair(data) {
    const from = cx.cx_alloc(data.length)
    new Uint8Array(cx.memory.buffer, from, data.length).set(data)
    const reply = cx.cx_tidy_feed(handle, from, data.length)
    cx.cx_free(from, data.length)
    const size = new DataView(cx.memory.buffer).getUint32(reply, true)
    const out = Buffer.from(new Uint8Array(cx.memory.buffer, reply + 4, size))
    cx.cx_free(reply, size + 4)
    return out
  }

  function drop() {
    if (handle) cx.cx_tidy_drop(handle)
    handle = 0
  }

  const repairing = new Transform({
    transform(chunk, _, done) {
      if (chunk === JOINED) {
        if (handle) cx.cx_tidy_rejoin(handle)
        return done()
      }
      if (!known) {
        head = Buffer.concat([head, chunk])
        if (head.length < HEAD) return done()
        known = true
        chunk = head
        head = null
        if (isTransport(chunk)) handle = cx.cx_tidy_new()
      }
      if (!handle) return done(null, chunk)
      let out = chunk
      try {
        out = repair(chunk)
      } catch (error) {
        // The code can't be used again after this; the next stream loads it afresh.
        handle = 0
        if (core === cx) core = undefined
      }
      done(null, out)
    },
    flush(done) {
      done(null, known ? undefined : head)
    },
    destroy(error, done) {
      drop()
      done(error)
    },
  })
  /** Whether this turned out to be a stream that can be joined again. */
  repairing.transport = () => handle !== 0
  return repairing
}

tidy.JOINED = JOINED
module.exports = tidy
