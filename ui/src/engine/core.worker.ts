import '../polyfills'
/// <reference lib="webworker" />
// Runs the Rust core off the main thread. Only computes: the page does the
// networking and storage, because a blob worker has no usable origin on webOS.
import wasm from '../generated/core-wasm'

interface Exports {
  memory: WebAssembly.Memory
  cx_alloc(len: number): number
  cx_free(ptr: number, len: number): void
  cx_call(ptr: number, len: number): number
  cx_feed(kind: number, ptr: number, len: number): number
  cx_export(kind: number, ptr: number, len: number): number
  cx_import(kind: number, id: number, idLen: number, ptr: number, len: number): number
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const ready = (async () => {
  const text = atob(wasm)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  const { instance } = await WebAssembly.instantiate(bytes, {})
  return instance.exports as unknown as Exports
})()

function withBytes<T>(core: Exports, data: Uint8Array, use: (ptr: number) => T): T {
  const ptr = core.cx_alloc(data.length)
  new Uint8Array(core.memory.buffer, ptr, data.length).set(data)
  try {
    return use(ptr)
  } finally {
    core.cx_free(ptr, data.length)
  }
}

function take(core: Exports, ptr: number): Uint8Array {
  const length = new DataView(core.memory.buffer).getUint32(ptr, true)
  const out = new Uint8Array(core.memory.buffer, ptr + 4, length).slice()
  core.cx_free(ptr, length + 4)
  return out
}

export type Request =
  | { op: 'call'; method: string; params: object; now: number }
  | { op: 'feed'; kind: 0 | 1; data: ArrayBuffer }
  | { op: 'export'; kind: 0 | 1; id: string }
  | { op: 'import'; kind: 0 | 1; id: string; data: ArrayBuffer }

async function handle(request: Request): Promise<unknown> {
  const core = await ready
  switch (request.op) {
    case 'call': {
      const { method, params, now } = request
      const bytes = encoder.encode(JSON.stringify({ method, params, now }))
      const reply = JSON.parse(decoder.decode(take(core, withBytes(core, bytes, (ptr) => core.cx_call(ptr, bytes.length)))))
      if ('error' in reply) throw new Error(reply.error)
      return reply.ok
    }
    case 'feed': {
      const bytes = new Uint8Array(request.data)
      const count = withBytes(core, bytes, (ptr) => core.cx_feed(request.kind, ptr, bytes.length))
      if (count < 0) throw new Error('The file is damaged.')
      return count
    }
    case 'export': {
      const id = encoder.encode(request.id)
      return take(core, withBytes(core, id, (ptr) => core.cx_export(request.kind, ptr, id.length))).buffer
    }
    case 'import': {
      const id = encoder.encode(request.id)
      const data = new Uint8Array(request.data)
      return withBytes(core, id, (a) => withBytes(core, data, (b) => core.cx_import(request.kind, a, id.length, b, data.length))) === 1
    }
  }
}

self.onmessage = async ({ data }: MessageEvent<{ id: number; request: Request }>) => {
  try {
    const result = await handle(data.request)
    // Chromium 68 knows only this form, which the DOM's own types call a window's.
    const post = self.postMessage as (message: unknown, transfer: Transferable[]) => void
    post({ id: data.id, result }, result instanceof ArrayBuffer ? [result] : [])
  } catch (error) {
    // A trap leaves the module unusable; the page restarts the worker.
    self.postMessage({ id: data.id, error: (error as Error).message, fatal: error instanceof WebAssembly.RuntimeError })
  }
}
