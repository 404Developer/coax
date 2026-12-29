// What Chromium 68 (webOS 5) lacks and this app or its libraries use. Syntax
// is lowered by the build; these are the missing functions.
/* eslint-disable @typescript-eslint/no-explicit-any */
const scope = self as any
const add = (target: any, name: string, value: unknown) => {
  if (!(name in target)) Object.defineProperty(target, name, { value, writable: true, configurable: true })
}

add(scope, 'globalThis', scope)
add(scope, 'queueMicrotask', (work: () => void) => void Promise.resolve().then(work).catch((error) => setTimeout(() => { throw error })))
add(Object, 'fromEntries', (entries: Iterable<[string, unknown]>) => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of entries) out[key] = value
  return out
})
add(Array.prototype, 'flat', function (this: unknown[], depth = 1): unknown[] {
  return this.reduce<unknown[]>((out, item) => out.concat(depth > 0 && Array.isArray(item) ? (item as any).flat(depth - 1) : [item]), [])
})
add(Array.prototype, 'flatMap', function (this: unknown[], map: (value: unknown, index: number) => unknown) {
  return (this.map(map) as any).flat()
})
const at = function (this: ArrayLike<unknown>, index: number) { return this[index < 0 ? this.length + index : index] }
add(Array.prototype, 'at', at)
add(String.prototype, 'at', at)
add(String.prototype, 'replaceAll', function (this: string, find: string, by: string) { return this.split(find).join(by) })
add(Promise, 'allSettled', (all: Iterable<unknown>) => Promise.all(Array.from(all, (one) => Promise.resolve(one).then(
  (value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }),
))))
if (typeof Element !== 'undefined') {
  add(Element.prototype, 'replaceChildren', function (this: Element, ...nodes: Node[]) {
    while (this.firstChild) this.removeChild(this.firstChild)
    this.append(...nodes)
  })
}

export {}
