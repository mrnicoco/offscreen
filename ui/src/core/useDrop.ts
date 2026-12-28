import { type RefObject, useEffect, useRef } from 'react'
import { addDrop, type Drop } from './drag.ts'

// Lets something be dropped on an element.
export function useDrop(place: RefObject<Element | null>, drop: Drop) {
  const latest = useRef(drop)
  latest.current = drop
  useEffect(() => place.current ? addDrop(place.current, {
    accepts: what => latest.current.accepts(what),
    over: (what, at) => latest.current.over?.(what, at),
    leave: () => latest.current.leave?.(),
    drop: (what, at) => latest.current.drop(what, at),
  }) : undefined, [place])
}
