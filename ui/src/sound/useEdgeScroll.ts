import { type RefObject, useEffect } from 'react'
import { onFrame } from '../core/frame.ts'

// While something is carried near the left or right edge of a panel, the panel scrolls to show what is beyond it.
export function useEdgeScroll(place: RefObject<HTMLElement | null>, edge = 56) {
  useEffect(() => {
    let x = 0, y = 0
    const stop = new AbortController()
    addEventListener('pointermove', e => { x = e.clientX; y = e.clientY }, { signal: stop.signal, capture: true, passive: true })
    const still = onFrame(() => {
      const e = place.current
      if (!e || !document.documentElement.dataset.carrying) return
      const r = e.getBoundingClientRect()
      if (y < r.top || y > r.bottom || x < r.left || x > r.right) return
      const by = x < r.left + edge ? x - r.left - edge : x > r.right - edge ? x - r.right + edge : 0
      if (by) e.scrollLeft += by / 2.5
    })
    return () => { stop.abort(); still() }
  }, [place, edge])
}
