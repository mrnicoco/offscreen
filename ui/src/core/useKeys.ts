import { type RefObject, useEffect, useRef } from 'react'
import { addShortcuts, type Shortcuts } from './keys.ts'

// Shortcuts that work while the mouse is over an element, or everywhere when there is no element.
export function useKeys(place: RefObject<Element | null> | null, shortcuts: Shortcuts) {
  const latest = useRef(shortcuts)
  latest.current = shortcuts
  const names = Object.keys(shortcuts).join(' ')
  useEffect(() => {
    if (place && !place.current) return
    const stable: Shortcuts = Object.fromEntries(names.split(' ').filter(Boolean).map(name => [name, {
      get does() { return latest.current[name]?.does ?? '' },
      run: e => latest.current[name]?.run(e) ?? undefined,
      ...(latest.current[name]?.up ? { up: () => latest.current[name]?.up?.() } : {}),
    }]))
    return addShortcuts(place ? place.current : null, stable)
  }, [place, names])
}
