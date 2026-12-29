import type { Signal } from 'solid-js'
import { createStore, reconcile, unwrap } from 'solid-js/store'

/**
 * Storage for a resource whose newer value updates the older one in place,
 * matching items by id. Lists on screen then keep their elements, and with
 * them the viewer's focus and scroll position, when a source refreshes.
 */
export function steady<T>(initial: T | undefined): Signal<T | undefined> {
  const [store, setStore] = createStore<{ value: T | undefined }>({ value: initial })
  const set = (next: unknown) => {
    const value = typeof next === 'function' ? next(unwrap(store).value) : next
    setStore('value', reconcile(value))
    return store.value
  }
  return [() => store.value, set as Signal<T | undefined>[1]]
}
