// A line that moves one setting over time. The timeline shows it over the film, and the sound editor beside the knob.
import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { format } from '../controls/scale.ts'
import { pull } from '../core/drag.ts'
import { onFrame } from '../core/frame.ts'
import { studio } from '../core/studio.ts'
import { useKeys } from '../core/useKeys.ts'
import { useStudio } from '../core/useStudio.ts'
import { resolve } from './address.ts'
import { type Axis, axisOf, pathOf } from './axis.ts'
import * as curves from './curve.ts'
import { firstDepth, setCurve } from './edits.ts'
import { baseOf, curveAt, curveOf, type Point, type Shape } from './evaluate.ts'
import { layerTime, readingOf } from './live.ts'
import { laneOf, setLane, useLane } from './lane.ts'
import { wordsOf } from './words.ts'
import './sound.css'

export type CurveLaneProps = {
  at: string               // the address of the setting
  start: number            // the second at the left edge that is second 0 for the layer
  pixelsPerSecond: number
  height: number
  seconds?: number         // how much time the lane shows. The whole film, unless it says otherwise
  snap?: (seconds: number) => number  // to the grid, in seconds from the left edge
}

export function useSetting(at: string) {
  const project = useStudio(s => s.project), catalogue = useStudio(s => s.catalogue)
  return useMemo(() => (project && catalogue ? resolve(project, catalogue, at) : undefined), [project, catalogue, at])
}

export function CurveLane({ at, start, pixelsPerSecond, height, seconds, snap }: CurveLaneProps) {
  const found = useSetting(at), lane = useLane(at), film = useStudio(s => s.project?.length_seconds ?? 0)
  const svg = useRef<SVGSVGElement>(null), dot = useRef<SVGCircleElement>(null), hovered = useRef<number | null>(null), added = useRef(0)
  const [held, setHeld] = useState<Axis | null>(null), [says, setSays] = useState<{ x: number; y: number; text: string } | null>(null)
  const spec = found?.spec, curve = curveOf(found?.value), base = spec ? baseOf(found.value, spec) : 0
  const axis = held ?? (spec ? axisOf(spec, base, curve, height) : null)
  const view = useRef({ start, pixelsPerSecond, axis }); view.current = { start, pixelsPerSecond, axis }

  useEffect(() => onFrame(() => {
    const e = dot.current, r = readingOf(at), v = view.current
    if (!e || !r || !v.axis) return
    const t = layerTime(at), shown = r.moved && t >= 0
    e.style.display = shown ? '' : 'none'
    if (shown) { e.setAttribute('cx', String((v.start + t) * v.pixelsPerSecond)); e.setAttribute('cy', String(v.axis.toY(r.read(t)))) }
  }), [at])

  const remove = (i: number | null) => {
    if (i === null || !found || !curve[i]) return false
    studio.edit(`Removed a point from ${wordsOf(found)}`, [setCurve(at, curves.remove(curve, i))])
    setLane(at, { point: null })
  }
  useKeys(svg, { Delete: { does: 'Remove the point', run: () => remove(hovered.current ?? laneOf(at).point) as false | void } })
  if (!found || !spec || !axis) return null

  const length = seconds ?? film, toX = (t: number) => (start + t) * pixelsPerSecond
  const time = (e: { clientX: number; altKey: boolean }) => {
    const x = (e.clientX - svg.current!.getBoundingClientRect().left) / pixelsPerSecond
    return Math.min(length, snap && !e.altKey ? snap(x) : x) - start
  }
  const offset = (e: { clientY: number }) => axis.toValue(e.clientY - svg.current!.getBoundingClientRect().top) - base
  const say = (p: Point) => setSays({ x: toX(p[0]), y: axis.toY(base + p[1]), text: format(spec, base + p[1]) })

  // Every drag shows its result at once and is one edit in the history. The axis holds still until it ends.
  const drag = (e: PointerEvent, first: Point[] | null, label: string, follow: (e: globalThis.PointerEvent) => Point[], click?: () => void) => {
    const gesture = studio.gesture(), done = () => { setHeld(null); setSays(null) }
    setHeld(axis)
    if (first) gesture.update([setCurve(at, first)])
    pull(e, {
      move: (_x, _y, e) => gesture.update([setCurve(at, follow(e))]),
      end: moved => { if (moved || first) gesture.commit(`${label} ${wordsOf(found)}`); else { gesture.cancel(); click?.() } done() },
      cancel: () => { gesture.cancel(); done() },
    })
  }
  const grab = (e: PointerEvent, i: number, from = curve, isNew = false) => {
    e.stopPropagation()
    setLane(at, { point: i })
    say(from[i])
    drag(e, isNew ? from : null, isNew ? 'Added a point to' : 'Moved a point of', e => {
      const next = curves.move(from, i, time(e), offset(e))
      say(next[i])
      return next
    })
  }
  const down = (e: PointerEvent) => {
    if (e.button) return
    studio.select({ setting: at })
    if (lane.tool === 'draw') {
      const drawn: Point[] = [[Math.max(0, time(e)), offset(e)]], close = Math.abs(axis.toValue(height / 2 - 1) - axis.toValue(height / 2 + 1)) / 2
      return drag(e, null, 'Drew', e => {
        const p: Point = [Math.max(0, time(e)), offset(e)], last = drawn.at(-1)!
        // Going back over a part that was just drawn replaces it.
        const [a, b] = [Math.min(last[0], p[0]), Math.max(last[0], p[0])]
        const kept = drawn.filter(q => q === last || q[0] < a || q[0] > b)
        drawn.splice(0, drawn.length, ...kept, p)
        say(p)
        return curves.draw(curve, drawn, close)
      })
    }
    const { curve: next, index } = curves.add(curve, time(e), offset(e))
    added.current = performance.now()
    grab(e, index, next, true)
  }

  const y = axis.toY(base)
  return <div className="curve-lane" data-tool={lane.tool} style={{ width: length * pixelsPerSecond, height }}>
    <svg ref={svg} width={length * pixelsPerSecond} height={height} onPointerDown={down} role="group" aria-label={`Automation of ${wordsOf(found)}`}>
      <line className="rest" x1={0} x2={length * pixelsPerSecond} y1={y} y2={y} />
      <path className="line" d={pathOf(curve, base, axis, toX, -start, length - start)} />
      {curve.map((p, i) => <g key={i} className="point" data-on={lane.point === i || undefined} transform={`translate(${toX(p[0])} ${axis.toY(base + p[1])})`}
        onPointerDown={e => { if (!e.button) grab(e, i) }} onDoubleClick={() => { if (performance.now() - added.current > 600) remove(i) }}  // not the point that this same double click made
        onPointerEnter={() => { hovered.current = i; if (!held) say(p) }} onPointerLeave={() => { hovered.current = null; if (!held) setSays(null) }}>
        <circle className="reach" r={11} /><circle r={4.5} />
      </g>)}
      <circle ref={dot} className="now" r={4} />
    </svg>
    {says && <output className="says" style={{ left: says.x, top: says.y, translate: says.y < 34 ? '10px 6px' : '10px -28px' }}>{says.text}</output>}
  </div>
}

const forms: { shape: Shape; name: string; path: string }[] = [
  { shape: 'line', name: 'Straight to the next point', path: 'M2 12L16 3' },
  { shape: 'smooth', name: 'Smooth to the next point', path: 'M2 12C9 12 9 3 16 3' },
  { shape: 'hold', name: 'Hold, then jump to the next point', path: 'M2 12H11V3H16' },
]

// The buttons of a lane: how to draw, ready-made shapes, and what the point in hand does until the next one.
export function CurveTools({ at }: { at: string }) {
  const found = useSetting(at), lane = useLane(at), [open, setOpen] = useState(false)
  if (!found?.spec) return null
  const spec = found.spec, curve = curveOf(found.value), base = baseOf(found.value, spec), point = lane.point !== null ? curve[lane.point] : undefined
  const put = (shape: (typeof curves.shapes)[number]) => {
    const { loop } = studio.state, shift = studio.now() - layerTime(at)
    const from = Math.max(0, (loop.on ? loop.from : studio.now()) - shift), to = Math.max(from + 0.05, loop.on ? loop.to - shift : from + 2)
    const by = curve.length ? Math.max(...curve.map(p => Math.abs(p[1])), firstDepth(spec, base)) : firstDepth(spec, base)
    const made = shape.make(from, to, curveAt(curve, from), curveAt(curve, from) + by)
    studio.edit(`Drew a ${shape.name.toLowerCase()} on ${wordsOf(found)}`, [setCurve(at, [...curve.filter(p => p[0] < from), ...made, ...curve.filter(p => p[0] > to)])])
    setOpen(false)
  }
  return <div className="curve-tools">
    <div role="group" aria-label="How to draw">
      <button aria-pressed={lane.tool === 'points'} title="Click to add a point, drag to move it, double-click to remove it" onClick={() => setLane(at, { tool: 'points' })}>Points</button>
      <button aria-pressed={lane.tool === 'draw'} title="Draw the line by hand" onClick={() => setLane(at, { tool: 'draw' })}>Draw</button>
      <button aria-expanded={open} title="Put a ready-made shape in the loop, or in the next two seconds" onClick={() => setOpen(!open)}>Shapes</button>
    </div>
    {open && <div role="group" aria-label="Shapes">{curves.shapes.map(s => <button key={s.name} title={s.name} aria-label={s.name} onClick={() => put(s)}><ShapeIcon make={s.make} /></button>)}</div>}
    {point && lane.point! < curve.length - 1 && <div role="group" aria-label="From this point on">{forms.map(f =>
      <button key={f.shape} title={f.name} aria-label={f.name} aria-pressed={(point[2] ?? 'line') === f.shape}
        onClick={() => studio.edit(`Reshaped ${wordsOf(found)}`, [setCurve(at, curves.reshape(curve, lane.point!, f.shape))])}>
        <svg width="18" height="15" aria-hidden="true"><path d={f.path} /></svg></button>)}</div>}
  </div>
}

function ShapeIcon({ make }: { make: (from: number, to: number, low: number, high: number) => Point[] }) {
  const line = make(0, 1, 0, 1), d = Array.from({ length: 37 }, (_, i) => `${i ? 'L' : 'M'}${(2 + i / 2).toFixed(1)} ${(13 - 11 * curveAt(line, i / 36)).toFixed(1)}`).join('')
  return <svg width="22" height="15" aria-hidden="true"><path d={d} /></svg>
}

