// The grid of the editors, and quantize.
import { beatOf, clamp, tidy, type Note, type Picked } from './notes.ts'

export type Grid = { step: number; triplet: boolean; snap: boolean }
export const steps = [{ step: 1, name: '1/4' }, { step: 0.5, name: '1/8' }, { step: 0.25, name: '1/16' }, { step: 0.125, name: '1/32' }]

/** The size of one step in beats. A triplet puts three steps where there were two. */
export const stepOf = (g: Grid) => (g.triplet ? (g.step * 2) / 3 : g.step)
export const gridName = (g: Grid) => (steps.find(s => s.step === g.step)?.name ?? `${g.step}`) + (g.triplet ? ' triplets' : '')

export const line = (step: number, k: number) => tidy(k * step)
/** The nearest line, or the same place when snap is off or held off. */
export const snap = (beat: number, g: Grid, free = false) => (free || !g.snap ? tidy(beat) : line(stepOf(g), Math.round(beat / stepOf(g))))
/** The step that holds this place. The small extra keeps a point that is exactly on a line in the step that starts there. */
export const stepAt = (beat: number, g: Grid) => Math.floor(beat / stepOf(g) + 1e-6)
export const onGrid = (beat: number, g: Grid) => Math.abs(beat / stepOf(g) - Math.round(beat / stepOf(g))) * stepOf(g) < 1e-3

export type Quantize = { strength: number; swing: number }

/**
 * Slides notes towards the grid: strength 0 leaves them, 1 puts them on it. Swing makes every second step late, by up
 * to a third of a step, which at 1 is a triplet feel. A note that is played just before the end of the pattern belongs
 * to the first beat of the next round, so it goes to the start.
 */
export function quantize(notes: Note[], picked: Picked, g: Grid, length: number, { strength, swing }: Quantize): Note[] {
  const step = stepOf(g), all = picked.size === 0
  return notes.map((n, i) => {
    if (!all && !picked.has(i)) return n
    const from = beatOf(n), k = Math.round(from / step)
    const to = k * step + (Math.abs(k % 2) === 1 ? (clamp(swing, 0, 1) * step) / 3 : 0)
    if (to >= length - 1e-6) return strength >= 0.5 ? { ...n, beat: 0 } : n
    const beat = tidy(from + (to - from) * clamp(strength, 0, 1))
    return beat === from ? n : { ...n, beat }
  })
}
