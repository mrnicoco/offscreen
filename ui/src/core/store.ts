import { useSyncExternalStore } from 'react'

// A small state that belongs to one panel and that its gestures change from outside of React.
export class Store<T extends object> {
  #listeners = new Set<() => void>()
  state: T
  constructor(state: T) { this.state = state }
  set(change: Partial<T>) {
    if (Object.entries(change).every(([k, v]) => Object.is(this.state[k as keyof T], v))) return
    this.state = { ...this.state, ...change }
    for (const l of this.#listeners) l()
  }
  subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
}
export const useStore = <T extends object, U>(store: Store<T>, choose: (state: T) => U): U => useSyncExternalStore(store.subscribe, () => choose(store.state))
