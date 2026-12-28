import { useEffect, useRef } from 'react'
import { onFrame } from '../core/frame.ts'
import { studio } from '../core/studio.ts'

// The level of a layer at the moment that is heard. `flat` goes from left to right.
export function Meter({ at, flat = false, style }: { at: string; flat?: boolean; style?: React.CSSProperties }) {
  const bar = useRef<HTMLSpanElement>(null), over = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let level = -60, shown = -1, last = 0
    return onFrame(time => {
      level = Math.max(studio.peak(at), level - (time - last) * 0.03, -60)
      last = time
      const x = Math.min(1, (level + 60) / 60)
      if (x === shown || !bar.current) return
      shown = x
      bar.current.style.transform = flat ? `scale(${x}, 1)` : `scale(1, ${x})`
      over.current!.style.transform = level > 0 ? 'none' : flat ? 'scale(0, 1)' : 'scale(1, 0)'
    })
  }, [at, flat])
  return <span className={flat ? 'meter flat' : 'meter'} style={style} aria-hidden="true"><span ref={bar} /><span ref={over} className="over" /></span>
}
