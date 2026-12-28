// The vertical axis of a curve. It zooms on the part of the range that the line uses, and turns like the knob of the setting.
import { fromKnob, tidy, toKnob } from '../controls/scale.ts'
import { curveAt, type Point } from './evaluate.ts'
import type { Spec } from './types.ts'

const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x))
const margin = 9  // room for the handles

export type Axis = { low: number; high: number; toY(value: number): number; toValue(y: number): number }

export function axisOf(spec: Spec, base: number, curve: Point[], height: number, least = 0.3): Axis {
  if (spec.round) { const all = [base, ...curve.map(p => base + p[1])]; spec = { ...spec, low: Math.min(spec.low, Math.min(...all) - 180), high: Math.max(spec.high, Math.max(...all) + 180) } }  // it may turn more than once
  const used = [base, ...curve.map(p => base + p[1])].map(v => toKnob(spec, v))
  let low = Math.min(...used), high = Math.max(...used)
  const room = Math.max((high - low) * 0.2, (least - (high - low)) / 2)
  low = low - room, high = high + room
  if (low < 0) high = Math.min(1, high - low), low = 0
  if (high > 1) low = Math.max(0, low - (high - 1)), high = 1
  const inside = Math.max(1, height - 2 * margin)
  return {
    low, high,
    toY: value => margin + (1 - clamp((toKnob(spec, value) - low) / (high - low), 0, 1)) * inside,
    toValue: y => tidy(fromKnob(spec, clamp(low + (1 - (y - margin) / inside) * (high - low), 0, 1))),
  }
}

// The line of a curve as an SVG path, from `from` to `to` in the layer's own time.
export function pathOf(curve: Point[], base: number, axis: Axis, toX: (t: number) => number, from: number, to: number): string {
  const at = (t: number, offset: number) => `${toX(t).toFixed(1)} ${axis.toY(base + offset).toFixed(1)}`
  let d = `M${at(from, curveAt(curve, from))}`
  for (let i = 0; i < curve.length; ++i) {
    const [t, v, shape] = curve[i], next = curve[i + 1]
    if (t >= from && t <= to) d += `L${at(t, v)}`
    if (!next || next[0] < from || t > to) continue
    if (shape === 'hold') { d += `L${at(next[0], v)}`; continue }
    const wide = toX(next[0]) - toX(t), n = Math.min(48, Math.ceil(wide / 5))  // on a knob in equal ratios, a straight line is bent
    for (let k = 1; k < n; ++k) { const x = t + (next[0] - t) * k / n; d += `L${at(x, curveAt(curve, x))}` }
  }
  return `${d}L${at(to, curveAt(curve, to))}`
}
