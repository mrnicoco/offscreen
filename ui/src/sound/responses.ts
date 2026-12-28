// What the effects do to a sound, calculated with the formulas of engine/src/effects.h, for the graphs on their cards.
const rate = 48000
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x))
const db = (gain: number) => (gain <= 1e-6 ? -120 : 20 * Math.log10(gain))
const warp = (hz: number) => Math.tan(Math.PI * clamp(hz, 10, 0.45 * rate) / rate)

// The gain of direct + mid * band + low * lowpass at a frequency, for the filter with this frequency and damping.
function gain(hz: number, g: number, k: number, direct: number, mid: number, low: number): number {
  const x = Math.tan(Math.PI * Math.min(hz, 0.499 * rate) / rate) / g, re = 1 - x * x, im = k * x
  return Math.hypot(direct * re + low, direct * im + mid * x) / Math.hypot(re, im)
}

export function filterDb(type: string, hz: number, cutoff: number, resonance: number, slope = 12): number {
  const k = 2 - 2 * resonance, g = warp(cutoff)
  const one = db(type === 'lowpass' ? gain(hz, g, k, 0, 0, 1) : type === 'highpass' ? gain(hz, g, k, 1, -k, -1) : gain(hz, g, k, 0, k, 0))
  return slope === 24 ? 2 * one : one
}

export type Band = { shape: string; hz: number; gain_db: number; q: number }
export function bandDb(b: Band, hz: number): number {
  const a = 10 ** (b.gain_db / 40), g = warp(b.hz), k = 1 / b.q
  if (b.shape === 'low_shelf') return db(gain(hz, g / Math.sqrt(a), k, 1, k * (a - 1), a * a - 1))
  if (b.shape === 'high_shelf') return db(gain(hz, g * Math.sqrt(a), k, a * a, k * (1 - a) * a, 1 - a * a))
  return db(gain(hz, g, k / a, 1, k / a * (a * a - 1), 0))
}

// How loud a steady sound of `input` dB comes out of a compressor.
export function compressed(input: number, threshold: number, ratio: number, knee: number, makeup = 0): number {
  const over = input - threshold, half = knee / 2, slope = 1 / ratio - 1
  const reduction = over <= -half ? 0 : over >= half ? slope * over : slope * (over + half) ** 2 / (4 * half)
  return input + reduction + makeup
}
export const saturated = (x: number, drive_db: number, output_db: number) => Math.tanh(x * 10 ** (drive_db / 20)) * 10 ** (output_db / 20)

// A frequency on a line from 20 Hz to 20 kHz, in equal ratios.
export const hzToX = (hz: number) => Math.log(clamp(hz, 20, 20000) / 20) / Math.log(1000)
export const xToHz = (x: number) => 20 * 1000 ** clamp(x, 0, 1)
