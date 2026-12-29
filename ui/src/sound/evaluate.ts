// How a setting moves over time, calculated as the engine does in engine/src/setting.h, so that what is drawn is what is heard.
import type { CurvePoint, Signal } from '../core/types.ts'
import { isObj, objects, type Catalogue, type Json, type Obj, type Spec } from './types.ts'

export type Point = CurvePoint
export type Shape = NonNullable<Point[2]>
export type Around = {
  catalogue: Catalogue
  notes?: number[]                    // when the notes of the layer start, for envelopes that restart
  loudness?: (track: string) => number  // in dB, for followers. Only known for this moment
  start?: () => number                // the second of the film where the layer's own time began
  beats?: (seconds: number) => number   // counts the beats of the film, for LFOs that follow them
  fps?: number
  signals?: { [id: string]: Signal }  // what was measured in the film
}
export type Mover = (t: number) => number

const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x))

export const baseOf = (value: Json | undefined, spec: Spec): number =>
  typeof value === 'number' ? value : isObj(value) && typeof value.value === 'number' ? value.value : spec.initial
export const curveOf = (value: Json | undefined): Point[] => (isObj(value) && Array.isArray(value.curve) ? (value.curve as Point[]) : [])
export const modulatorsOf = (value: Json | undefined): Obj[] => (isObj(value) ? objects(value.modulators) : [])
export const isMoved = (value: Json | undefined) => curveOf(value).length > 0 || modulatorsOf(value).length > 0

export function curveAt(curve: Point[], t: number): number {
  if (!curve.length) return 0
  if (t <= curve[0][0]) return curve[0][1]
  let low = 0, high = curve.length  // the first point after t
  while (low < high) { const middle = (low + high) >> 1; if (curve[middle][0] <= t) low = middle + 1; else high = middle }
  if (low === curve.length) return curve[low - 1][1]
  const a = curve[low - 1], b = curve[low]
  if (a[2] === 'hold') return a[1]
  let x = (t - a[0]) / (b[0] - a[0])
  if (a[2] === 'smooth') x = x * x * (3 - 2 * x)
  return a[1] + (b[1] - a[1]) * x
}

const u64 = (x: bigint) => BigInt.asUintN(64, x)
export function randomAt(seed: number, index: number): number {
  let z = u64(BigInt(seed) * 0x9E3779B97F4A7C15n + u64(BigInt(index)) * 0xD1B54A32D192ED03n + 0x632BE59BD9B4E019n)
  z = u64((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n)
  z = u64((z ^ (z >> 27n)) * 0x94D049BB133111EBn)
  return Number(BigInt.asIntN(32, (z ^ (z >> 31n)) >> 32n)) / 2147483648
}

export function lfoWave(shape: string, turns: number, seed = 1): number {
  const cycle = Math.floor(turns), p = turns - cycle
  switch (shape) {
    case 'triangle': return 1 - 4 * Math.abs(p - 0.5)
    case 'saw': return 2 * p - 1
    case 'square': return p < 0.5 ? 1 : -1
    case 'steps': return randomAt(seed, cycle)
    case 'drift': { const a = randomAt(seed, cycle), b = randomAt(seed, cycle + 1); return a + (b - a) * p * p * (3 - 2 * p) }
    default: return Math.sin(2 * Math.PI * p)
  }
}

export function envelopeAt(t: number, attack: number, hold: number, decay: number): number {
  if (t < 0) return 0
  if (t < attack) return t / attack
  const after = t - attack - hold
  return after <= 0 || decay <= 0 ? 1 : Math.exp(-6.9078 * after / decay)
}

// The sum of a moving speed since the start. The engine adds it up tick by tick, and this does it in steps of 2 ms.
function turnsOf(rate: Mover): Mover {
  const step = 0.002, sums = [0]
  return t => {
    if (t <= 0) return 0
    const i = Math.floor(t / step)
    while (sums.length <= i + 1) { const n = sums.length - 1; sums.push(sums[n] + rate((n + 0.5) * step) * step) }
    return sums[i] + (sums[i + 1] - sums[i]) * (t / step - i)
  }
}

// Measured values, with the mean of the time around a moment, so that they move smoothly.
function smoothed({ values, rate }: Signal): (seconds: number, over: number) => number {
  const last = values.length - 1, sums = [0]
  for (let i = 0; i < last; ++i) sums.push(sums[i] + (values[i] + values[i + 1]) / 2)
  const at = (x: number) => { const y = clamp(x, 0, last), i = Math.floor(y); return values[i] + (values[Math.min(i + 1, last)] - values[i]) * (y - i) }
  const area = (x: number) => {  // below the line, which goes on straight at both ends
    if (x <= 0) return x * values[0]
    if (x >= last) return sums[last] + (x - last) * values[last]
    const i = Math.floor(x)
    return sums[i] + (values[i] + at(x)) / 2 * (x - i)
  }
  return (seconds, over) => { const x = seconds * rate, half = over * rate / 2; return half < 1e-9 ? at(x) : (area(x + half) - area(x - half)) / (2 * half) }
}

// How long one turn of an LFO takes when it follows the beats or the frames of the film.
export const everyOf = (m: Obj): { unit: 'beats' | 'frames'; count: number } | undefined =>
  Number(m.every_beats) > 0 ? { unit: 'beats', count: Number(m.every_beats) } : Number(m.every_frames) > 0 ? { unit: 'frames', count: Number(m.every_frames) } : undefined

export function modulatorMover(m: Obj, around: Around): Mover {
  const specs = around.catalogue.modulators[String(m.type)] ?? {}
  const own = (name: string): Mover => (specs[name] ? mover(m[name], specs[name], around) : () => 0)
  const depth = own('depth')
  if (m.type === 'lfo') {
    const shape = String(m.shape ?? 'sine'), seed = Number(m.seed ?? 1), phase = own('phase'), rate = own('rate_hz'), fade = own('fade_in_s'), every = everyOf(m)
    const fixed = isMoved(m.rate_hz) ? undefined : rate(0)
    const start = around.start ?? (() => 0), beats = around.beats ?? (t => t * 2)
    const turns = every?.unit === 'beats' ? (t: number) => { const from = start(); return (beats(from + Math.max(0, t)) - beats(from)) / every.count }
      : every ? (t: number) => Math.max(0, t) * (around.fps ?? 24) / every.count
      : fixed === undefined ? turnsOf(rate) : (t: number) => Math.max(0, t) * fixed
    return t => { const over = fade(t); return lfoWave(shape, turns(t) + phase(t), seed) * depth(t) * (over > 0 ? clamp(t / over, 0, 1) : 1) }
  }
  if (m.type === 'envelope') {
    const attack = own('attack_s'), hold = own('hold_s'), decay = own('decay_s'), notes = m.every_note === true ? around.notes ?? [] : undefined
    return t => {
      let since = t
      if (notes) { const last = lastBefore(notes, t); since = last === undefined ? -1 : t - last }
      return envelopeAt(since, attack(t), hold(t), decay(t)) * depth(t)
    }
  }
  if (m.type === 'follow') {
    const floor = own('floor_db'), full = own('full_db')
    return t => clamp(((around.loudness?.(String(m.track ?? '')) ?? -120) - floor(t)) / Math.max(1, full(t) - floor(t)), 0, 1) * depth(t)
  }
  if (m.type === 'signal') {
    const signal = around.signals?.[String(m.signal ?? '')]
    if (!signal?.values.length) return () => 0
    const read = smoothed(signal), floor = own('floor'), full = own('full'), smooth = own('smooth_ms'), start = around.start ?? (() => 0)
    return t => { const low = floor(t), high = full(t); return clamp((read(start() + t, smooth(t) / 1000) - low) / (high === low ? 1 : high - low), 0, 1) * depth(t) }
  }
  return () => 0
}

function lastBefore(times: number[], t: number): number | undefined {
  let low = 0, high = times.length
  while (low < high) { const middle = (low + high) >> 1; if (times[middle] <= t) low = middle + 1; else high = middle }
  return low ? times[low - 1] : undefined
}

// Prepares a setting once. The result then gives its value at any second of the layer's own time.
export function mover(value: Json | undefined, spec: Spec, around: Around): Mover {
  const base = baseOf(value, spec), curve = curveOf(value)
  const parts = modulatorsOf(value).filter(m => m.bypass !== true).map(m => modulatorMover(m, around))
  if (!curve.length && !parts.length) { const still = spec.round ? base : clamp(base, spec.low, spec.high); return () => still }
  return t => {
    let x = base + curveAt(curve, t)
    for (const part of parts) x += part(t)
    return spec.round ? x : clamp(x, spec.low, spec.high)
  }
}
export const valueAt = (value: Json | undefined, spec: Spec, t: number, around: Around) => mover(value, spec, around)(t)

// The lowest and highest value that a setting can reach, for the arc around its knob.
export function reach(value: Json | undefined, spec: Spec, catalogue: Catalogue): [number, number] {
  let low = baseOf(value, spec), high = low
  const curve = curveOf(value).map(p => p[1])
  if (curve.length) low += Math.min(...curve), high += Math.max(...curve)
  for (const m of modulatorsOf(value)) {
    const depth = catalogue.modulators[String(m.type)]?.depth
    if (!depth || m.bypass === true) continue
    const [a, b] = reach(m.depth, depth, catalogue)
    if (['lfo', 'key', 'random'].includes(String(m.type))) { const w = Math.max(Math.abs(a), Math.abs(b)); low -= w, high += w }
    else low += Math.min(0, a), high += Math.max(0, b)
  }
  return [clamp(low, spec.low, spec.high), clamp(high, spec.low, spec.high)]
}
