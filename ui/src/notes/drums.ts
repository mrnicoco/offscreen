// Drum patterns: a row for each pad, a hit for each note.
import { nameOf, type Layer } from '../core/types.ts'
import { line, onGrid, stepAt, stepOf, type Grid } from './grid.ts'
import { add, beatOf, clamp, move, pitchOf, type Edited, type Note, type Picked } from './notes.ts'

export type Row = { key: number; name: string; pad?: string }

/** One row per pad in the order of the track, then one for each key that is written but that no pad answers. */
export function rowsOf(pads: Layer[], notes: Note[]): Row[] {
  const rows: Row[] = pads.filter(p => p.key !== undefined).map(p => ({ key: pitchOf(p.key!), name: nameOf(p), pad: p.id }))
  const known = new Set(rows.map(r => r.key))
  const silent = [...new Set(notes.map(n => pitchOf(n.pitch)))].filter(k => !known.has(k)).sort((a, b) => a - b)
  return [...rows, ...silent.map(key => ({ key, name: `Key ${key}` }))]
}

/** Hits on the steps from one to another, skipping the ones that are taken: a stroke of the mouse leaves no gaps. */
export function paint(notes: Note[], key: number, from: number, to: number, g: Grid, length: number, velocity = 0.8): Edited {
  const step = stepOf(g), taken = notes.filter(n => pitchOf(n.pitch) === key).map(beatOf), more: Note[] = []
  for (let k = Math.max(0, Math.min(from, to)); k <= Math.max(from, to) && k * step < length - 1e-6; ++k) {
    const beat = line(step, k)
    if (!taken.some(t => Math.abs(t - beat) < step * 0.45)) more.push({ beat, beats: Math.min(0.25, step), pitch: key, velocity })
  }
  return add(notes, more)
}

/** The hit under the mouse, or -1. A hit on the grid fills its square. One that was played by hand has its own place. */
export function hitAt(notes: Note[], key: number, beat: number, g: Grid): number {
  let best = -1, distance = Infinity
  notes.forEach((n, i) => {
    if (pitchOf(n.pitch) !== key) return
    const at = beatOf(n), into = beat - at
    const inside = onGrid(at, g) ? stepAt(at, g) === stepAt(beat, g) : into >= 0 && into < Math.min(0.25, stepOf(g))
    if (inside && Math.abs(into) < distance) { best = i; distance = Math.abs(into) }
  })
  return best
}

export type Fill = { every: number; off?: number; accent?: number }
export const fills: { name: string; fill?: Fill }[] = [
  { name: 'On every beat', fill: { every: 1 } }, { name: 'Between the beats', fill: { every: 1, off: 0.5 } },
  { name: 'Every 1/8', fill: { every: 0.5, accent: 2 } }, { name: 'Every 1/16', fill: { every: 0.25, accent: 4 } },
  { name: 'On 2 and 4', fill: { every: 2, off: 1 } }, { name: 'Clear this row' },
]
/** Replaces a row. With an accent, only every such hit is strong. */
export function fillRow(notes: Note[], key: number, length: number, fill?: Fill): Note[] {
  const others = notes.filter(n => pitchOf(n.pitch) !== key), more: Note[] = []
  if (fill) for (let k = 0; ; ++k) {
    const beat = line(fill.every, k) + (fill.off ?? 0)
    if (beat >= length - 1e-6) break
    more.push({ beat, beats: 0.25, pitch: key, velocity: fill.accent && k % fill.accent ? 0.5 : 0.8 })
  }
  return [...others, ...more]
}

/** Moves hits over the rows as they are shown, because the keys of neighbouring pads don't follow each other. */
export function moveHits(notes: Note[], picked: Picked, by: { beats: number; rows: number }, rows: Row[], length: number): Edited {
  const row = (n: Note) => rows.findIndex(r => r.key === pitchOf(n.pitch)), at = [...picked].map(i => row(notes[i]!))
  const down = clamp(by.rows, -Math.min(...at), rows.length - 1 - Math.max(...at)), moved = move(notes, picked, { beats: by.beats, pitch: 0 }, length)
  return !down ? moved : { ...moved, notes: moved.notes.map((n, i) => (picked.has(i) ? { ...n, pitch: rows[row(n) + down]!.key } : n)) }
}
