// The direction of a sound in the mixer. Drag it around to turn the sound.
import { useEffect, useRef } from 'react'
import { pull } from '../core/drag.ts'
import { onFrame } from '../core/frame.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { allSounds, carry, placeAt, putTo } from './mix.ts'
import { ringOf, sideOf, wayOf } from './place.ts'
import './mix.css'

export function Dial({ at, colour }: { at: string; colour: string }) {
  const project = useStudio(s => s.project), dot = useRef<SVGCircleElement>(null), box = useRef<SVGSVGElement>(null)
  const sound = project && allSounds().find(s => s.at === at)
  useEffect(() => {
    if (!sound) return
    let before = ''
    return onFrame(() => {
      const p = placeAt(sound), r = 5 + 12 * ringOf(p.d), x = (23 - Math.sin(p.az * Math.PI / 180) * r).toFixed(1), y = (23 - Math.cos(p.az * Math.PI / 180) * r).toFixed(1)
      if (before === x + y || !dot.current) return
      before = x + y
      dot.current.setAttribute('cx', x); dot.current.setAttribute('cy', y)
      box.current!.setAttribute('aria-valuenow', String(Math.round(p.az))); box.current!.setAttribute('aria-valuetext', sideOf(p.az))
    })
  }, [sound])
  if (!sound) return null
  const turn = (e: { clientX: number; clientY: number }) => { const b = box.current!.getBoundingClientRect(); return { az: Math.atan2(b.left + b.width / 2 - e.clientX, b.top + b.height / 2 - e.clientY) * 180 / Math.PI } }
  return <svg ref={box} className="dial-of-place" data-moves={wayOf(sound.layer) !== 'still' || undefined} viewBox="0 0 46 46" role="slider" tabIndex={0} aria-label={`Direction of ${sound.name}`} aria-valuemin={-180} aria-valuemax={180}
    onPointerDown={e => {
      if (e.button) return
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      studio.select({ layer: at, setting: null, items: [] })
      let hand: ReturnType<typeof carry> | undefined
      pull(e, { move: (_x, _y, event) => (hand ??= carry(sound)).move(turn(event)), end: () => hand?.end(`Turned ${sound.name}`), cancel: () => hand?.cancel() })
    }}
    onKeyDown={e => {
      const by = { ArrowLeft: 5, ArrowUp: 5, ArrowRight: -5, ArrowDown: -5 }[e.key]
      if (!by || e.metaKey || e.ctrlKey || e.altKey) return
      e.preventDefault(); e.stopPropagation()
      studio.edit(`Turned ${sound.name}`, putTo(sound, { az: placeAt(sound).az + (e.shiftKey ? by / 5 : by) }))
    }}>
    <title>{`Direction of ${sound.name}. Drag it around.`}</title>
    <circle className="plate" cx="23" cy="23" r="22" /><path className="front" d="M14.5 8.3A17 17 0 0 1 31.5 8.3" /><circle className="ears" cx="23" cy="23" r="3" /><circle ref={dot} className="dot" r="5.5" style={{ '--c': colour } as React.CSSProperties} />
  </svg>
}
