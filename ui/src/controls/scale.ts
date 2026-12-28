// How a value sits on a knob, and how it is written. Frequencies and times turn in equal ratios, levels in decibels.
import type { Spec } from '../core/types.ts'
import { readAs, typedAs } from './reads.ts'

export const wrap = (degrees: number) => ((degrees + 180) % 360 + 360) % 360 - 180
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x))

const quietest = -60  // a level knob starts here, and its last bit goes down to silence
const isLevel = (s: Spec) => !s.depth && s.unit === 'dB' && s.low <= -100
const isFree = (s: Spec) => s.high - s.low > 1e5  // such as the depth of a modulator, before its target is known
// The value from which a knob that reaches zero turns in equal ratios.
const knee = (s: Spec) => (s.unit === 'Hz' ? 0.05 : s.unit === 's' ? 0.01 : s.unit === 'ms' ? 1 : s.unit === ':1' || s.high >= 1000 ? 1 : 0)

export function toKnob(spec: Spec, value: number): number {
  const { low, high } = spec, v = clamp(value, low, high)
  if (spec.depth) return 0.5 + 0.5 * Math.cbrt(v / high)  // small depths take most of the turn, for any unit
  if (isLevel(spec)) return v <= quietest ? 0.04 * (v - low) / (quietest - low) : 0.04 + 0.96 * (v - quietest) / (high - quietest)
  if (isFree(spec)) return 0.5 + 0.5 * Math.sign(v) * Math.log1p(Math.abs(v)) / Math.log1p(high)
  const k = knee(spec)
  if (k && low >= 0 && high / Math.max(low, k) > 20) return Math.log((v + (low ? 0 : k)) / (low || k)) / Math.log((high + (low ? 0 : k)) / (low || k))
  return (v - low) / (high - low)
}

export function fromKnob(spec: Spec, position: number): number {
  const { low, high } = spec, p = clamp(position, 0, 1)
  if (p === 0) return low
  if (p === 1) return high
  if (spec.depth) return high * (2 * p - 1) ** 3
  if (isLevel(spec)) return p <= 0.04 ? low + (quietest - low) * p / 0.04 : quietest + (high - quietest) * (p - 0.04) / 0.96
  if (isFree(spec)) return Math.sign(p - 0.5) * Math.expm1(Math.abs(2 * p - 1) * Math.log1p(high))
  const k = knee(spec)
  if (k && low >= 0 && high / Math.max(low, k) > 20) return (low || k) * Math.exp(p * Math.log((high + (low ? 0 : k)) / (low || k))) - (low ? 0 : k)
  return low + p * (high - low)
}

const places = (x: number) => (Math.abs(x) >= 100 ? 0 : Math.abs(x) >= 10 ? 1 : 2)
const number = (x: number, digits = places(x)) => x.toFixed(digits).replace(/^-(?=0*\.?0*$)/, '').replace('-', '−')
const isShare = (s: Spec) => s.unit === '' && s.high <= (s.depth ? 2 : 1) && s.low >= -s.high

export function format(spec: Spec, value: number): string {
  const words = spec.reads && readAs(spec.reads, spec.steps, value)
  if (words !== undefined) return words
  if (spec.round && !spec.depth) { const a = Math.round(wrap(value)); return a === 0 ? 'Front' : Math.abs(a) === 180 ? 'Behind' : `${Math.abs(a)}° ${a > 0 ? 'left' : 'right'}` }
  switch (spec.unit) {
    case '°': return `${number(value, 0)}°`
    case 'm': return `${number(value, Math.abs(value) >= 10 ? 0 : 1)} m`
    case 'Hz': return Math.abs(value) >= 1000 ? `${number(value / 1000)} kHz` : `${number(value)} Hz`
    case 's': return Math.abs(value) < 1 ? `${number(value * 1000, value * 1000 >= 10 ? 0 : 1)} ms` : `${number(value)} s`
    case 'ms': return Math.abs(value) >= 1000 ? `${number(value / 1000)} s` : `${number(value)} ms`
    case 'dB': return !spec.depth && value <= -120 ? 'Silent' : `${number(value, 1)} dB`
    case 'semitones': return `${number(value, Number.isInteger(value) ? 0 : 2)} st`
    case ':1': return `${number(value)}:1`
    case 'x': return `${number(value, 2)}×`
    case 'turns': return `${number(value * 360, 0)}°`
    case '': return isShare(spec) ? `${number(value * 100, 0)} %` : number(value)
    default: return `${number(value)} ${spec.unit}`
  }
}

// Reads what somebody typed: "800", "0.8k", "-12 dB", "1,5 s", "35 ms", "40 %". The unit can be left out.
export function parse(spec: Spec, text: string): number | undefined {
  const known = spec.reads && typedAs(spec.reads, spec.steps, text)
  if (known !== undefined) return known
  if (spec.round) { const word = { f: 0, b: 180, l: 90, r: -90 }[text.trim().charAt(0).toLowerCase()]; if (word !== undefined) return word }
  const found = /^\s*([-−+]?\d*[.,]?\d+)\s*(k?hz|k|ms|s|%|°)?/i.exec(text)
  if (!found) return undefined
  let v = Number(found[1]!.replace('−', '-').replace(',', '.'))
  const unit = found[2]?.toLowerCase()
  if (unit?.startsWith('k')) v *= 1000
  if (spec.unit === 's' && unit === 'ms') v /= 1000
  if (spec.unit === 'ms' && unit === 's') v *= 1000
  if (spec.unit === 'turns') v /= 360
  if (isShare(spec)) v /= 100
  if (spec.round) return wrap(/r/i.test(text) ? -v : v)  // "30 right"
  return Number.isFinite(v) ? clamp(v, spec.low, spec.high) : undefined
}

// Enough digits to hear every step, and no more in the project file.
export const tidy = (value: number) => Number(value.toPrecision(5))
