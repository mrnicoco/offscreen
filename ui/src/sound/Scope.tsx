// Small pictures of movement: how a setting moves in the next seconds, and the wave of one modulator.
import { useEffect, useRef } from 'react'
import { onFrame } from '../core/frame.ts'
import { studio } from '../core/studio.ts'
import { Tempo } from '../core/time.ts'
import { type Axis, axisOf } from './axis.ts'
import { baseOf, curveAt, curveOf, everyOf, modulatorMover, reach } from './evaluate.ts'
import { aroundOf, layerTime, readingOf } from './live.ts'
import type { Obj } from './types.ts'

const seconds = 6

function useCanvas(draw: (c: CanvasRenderingContext2D, width: number, height: number, css: CSSStyleDeclaration) => void, changed: () => unknown) {
  const canvas = useRef<HTMLCanvasElement>(null), latest = useRef({ draw, changed })
  latest.current = { draw, changed }
  useEffect(() => {
    let last: unknown = {}
    return onFrame(() => {
      const e = canvas.current, key = latest.current.changed()
      if (!e || !e.clientWidth || key === last) return
      last = key
      const width = e.clientWidth, height = e.clientHeight, r = devicePixelRatio
      if (e.width !== Math.round(width * r) || e.height !== Math.round(height * r)) e.width = Math.round(width * r), e.height = Math.round(height * r)
      const c = e.getContext('2d')!
      c.setTransform(r, 0, 0, r, 0, 0); c.clearRect(0, 0, width, height)
      latest.current.draw(c, width, height, getComputedStyle(e))
    })
  }, [])
  return canvas
}
const of = (css: CSSStyleDeclaration, name: string, other: string) => css.getPropertyValue(name).trim() || other

export function Scope({ at }: { at: string }) {
  const kept = useRef<{ key: string; value: unknown; line: Path2D; axis: Axis } | null>(null)
  const canvas = useCanvas((c, width, height, css) => {
    const r = readingOf(at), catalogue = studio.state.catalogue
    if (!r?.spec || !catalogue) return
    const { spec, value } = r, t = layerTime(at), from = Math.floor(Math.max(0, t) / seconds) * seconds, toX = (s: number) => (s - from) / seconds * width
    const base = baseOf(value, spec), key = `${from} ${width}`
    if (kept.current?.key !== key || kept.current.value !== value) {  // the line stays while the playhead moves over it
      const [low, high] = reach(value, spec, catalogue), axis = axisOf(spec, base, [[0, low - base], [0, high - base]], height, 0.15), line = new Path2D()
      for (let x = 0; x <= width * 2; ++x) line.lineTo(x / 2, axis.toY(r.read(from + x / 2 / width * seconds)))
      kept.current = { key, value, line, axis }
    }
    const { line, axis } = kept.current
    c.fillStyle = of(css, '--edge', '#d3d7db')
    for (let s = Math.ceil(from); s < from + seconds; ++s) c.fillRect(toX(s), 0, 1, height)
    c.strokeStyle = of(css, '--soft', '#54575c'); c.lineWidth = 1; c.setLineDash([4, 4]); c.beginPath(); c.moveTo(0, axis.toY(base)); c.lineTo(width, axis.toY(base)); c.stroke(); c.setLineDash([])
    const curve = curveOf(value)
    if (curve.length && r.moved) {  // what the automation alone would do
      c.beginPath(); for (let x = 0; x <= width; x += 2) c.lineTo(x, axis.toY(base + curveAt(curve, from + x / width * seconds))); c.stroke()
    }
    c.strokeStyle = r.moved ? of(css, '--move-bright', '#ff6a26') : css.color; c.lineWidth = 2; c.stroke(line)
    if (t >= 0) {
      c.fillStyle = css.color; c.fillRect(toX(t) - 0.5, 0, 1, height)
      c.beginPath(); c.arc(toX(t), axis.toY(r.read(t)), 4.5, 0, 7); c.fill()
    }
  }, () => `${studio.now()} ${studio.state.project === null} ${version(readingOf(at)?.value)}`)
  return <canvas ref={canvas} className="scope" role="img" aria-label="How this value moves over six seconds" />
}

// A number that changes when a value of the project is replaced.
const versions = new WeakMap<object, number>()
let latestVersion = 0
function version(value: unknown): number | string {
  if (typeof value !== 'object' || value === null) return `=${value}`
  if (!versions.has(value)) versions.set(value, ++latestVersion)
  return versions.get(value)!
}

export function Wavelet({ modulator, at }: { modulator: Obj; at: string }) {
  const kept = useRef<{ modulator: Obj; move: (t: number) => number; most: number } | null>(null)
  const canvas = useCanvas((c, width, height, css) => {
    const { catalogue } = studio.state
    if (!catalogue) return
    if (kept.current?.modulator !== modulator) {
      const depth = catalogue.modulators[String(modulator.type)]?.depth, [low, high] = depth ? reach(modulator.depth, depth, catalogue) : [0, 1]
      // The picture shows its shape, whatever its depth, so a depth of 0 shows it too.
      const flat = !low && !high
      kept.current = { modulator, most: flat ? 1 : Math.max(Math.abs(low), Math.abs(high)), move: modulatorMover(flat ? { ...modulator, depth: 1 } : modulator, aroundOf(at)!) }
    }
    const { move, most } = kept.current, t = layerTime(at), every = everyOf(modulator)
    const rate = every ? (every.unit === 'beats' ? new Tempo(studio.state.project!).bpm(studio.now()) / 60 : studio.state.project!.fps ?? 24) / every.count : baseOf(modulator.rate_hz, { initial: 1, low: 0, high: 200, unit: 'Hz' })
    const wide = modulator.type === 'lfo' ? 2.5 / Math.max(0.05, rate) : 2, one = modulator.type === 'envelope', first = one ? 0 : Math.max(0, t) - wide / 2
    const toY = (v: number) => height / 2 - v / most * (height / 2 - 3)
    c.strokeStyle = of(css, '--move-bright', '#ff6a26'); c.lineWidth = 1.5; c.beginPath()
    if (modulator.type === 'follow') { const y = toY(move(t)); c.moveTo(0, y); c.lineTo(width, y) }
    else for (let x = 0; x <= width; ++x) c.lineTo(x, toY(move(Math.max(0, first + x / width * wide))))
    c.stroke()
    const x = one ? t / wide * width : width / 2
    if (x >= 0 && x <= width) { c.fillStyle = css.color; c.beginPath(); c.arc(x, toY(move(Math.max(0, t))), 3, 0, 7); c.fill() }
  }, () => `${studio.now()} ${version(modulator)}`)
  return <canvas ref={canvas} className="wavelet" aria-hidden="true" />
}
