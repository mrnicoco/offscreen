// The notes of a pattern and everything a hand can do to them. Positions and lengths are in beats, as in the project.
// Nothing here changes what it is given: each function returns a new list, and leaves untouched notes as they were
// (their id, or a pitch written as "C4"), so an edit only contains what the person did.

import type { Note } from '../core/types.ts'

export type { Note }
/** Which notes, by their place in the list. */
export type Picked = ReadonlySet<number>
export type Edited = { notes: Note[]; picked: Set<number> }

export const shortest = 1 / 64
export const lowest = 0, highest = 127

// The engine's own values for what a note leaves out.
export const beatOf = (n: Note) => n.beat ?? 0
export const beatsOf = (n: Note) => n.beats ?? 1
export const velocityOf = (n: Note) => n.velocity ?? 0.8

const letters: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export function pitchOf(pitch: number | string): number {
  if (typeof pitch === 'number') return pitch
  const m = /^([A-Ga-g])([#b]*)(-?\d+)$/.exec(pitch)
  if (!m) throw new Error(`"${pitch}" is not a pitch`)
  let p = letters[m[1].toUpperCase()] + 12 * (Number(m[3]) + 1)
  for (const sign of m[2]) p += sign === '#' ? 1 : -1
  return p
}
export const pitchName = (pitch: number) => names[((Math.round(pitch) % 12) + 12) % 12] + (Math.floor(Math.round(pitch) / 12) - 1)

export const clamp = (x: number, low: number, high: number) => Math.max(low, Math.min(high, x))
/** Removes what is left over from adding fractions, but keeps a third of a beat exact enough to stay a third. */
export const tidy = (x: number) => Number(x.toFixed(9))

export function add(notes: Note[], more: Note[]): Edited {
  return { notes: [...notes, ...more], picked: new Set(more.map((_, i) => notes.length + i)) }
}

export const remove = (notes: Note[], picked: Picked): Edited => ({ notes: notes.filter((_, i) => !picked.has(i)), picked: new Set() })

/** Moves notes together: the whole group stops where its first or last note meets an edge, so its shape survives. */
export function move(notes: Note[], picked: Picked, by: { beats: number; pitch: number }, length: number): Edited {
  const moved = [...picked].map(i => notes[i])
  if (!moved.length) return { notes, picked: new Set() }
  const starts = moved.map(beatOf), pitches = moved.map(n => pitchOf(n.pitch))
  const first = Math.min(...starts), last = Math.max(...starts)
  const room = Math.max(last, length - shortest)
  const beats = clamp(by.beats, -first, room - last)
  const pitch = clamp(Math.round(by.pitch), Math.min(0, lowest - Math.min(...pitches)), Math.max(0, highest - Math.max(...pitches)))
  if (!beats && !pitch) return { notes, picked: new Set(picked) }
  return change(notes, picked, n => ({ ...n, ...(beats ? { beat: tidy(beatOf(n) + beats) } : {}), ...(pitch ? { pitch: pitchOf(n.pitch) + pitch } : {}) }))
}

export const copy = (notes: Note[], picked: Picked): Edited =>
  add(notes, [...picked].sort((a, b) => a - b).map(i => { const { id: _, ...n } = notes[i]; return n }))

export const lengthen = (notes: Note[], picked: Picked, by: number, least = shortest): Edited =>
  change(notes, picked, n => ({ ...n, beats: tidy(Math.max(Math.min(least, beatsOf(n)), beatsOf(n) + by)) }))

export const strengthen = (notes: Note[], picked: Picked, how: (velocity: number) => number): Edited =>
  change(notes, picked, n => ({ ...n, velocity: Number(clamp(how(velocityOf(n)), 0.01, 1).toFixed(2)) }))

function change(notes: Note[], picked: Picked, how: (n: Note) => Note): Edited {
  return { notes: notes.map((n, i) => (picked.has(i) ? how(n) : n)), picked: new Set(picked) }
}

/** The notes that a rectangle touches. */
export function within(notes: Note[], box: { from: number; to: number; low: number; high: number }): Set<number> {
  const hit = new Set<number>()
  notes.forEach((n, i) => {
    const p = pitchOf(n.pitch)
    if (beatOf(n) < box.to && beatOf(n) + beatsOf(n) > box.from && p >= box.low && p <= box.high) hit.add(i)
  })
  return hit
}

const same = (n: Note) => JSON.stringify([n.id, beatOf(n), beatsOf(n), pitchOf(n.pitch), velocityOf(n)])

/** Puts a hand's changes on top of what somebody else did to the same pattern in the meantime. */
export function merge(before: Note[], mine: Note[], theirs: Note[]): Note[] {
  if (theirs === before) return mine
  const count = (list: Note[]) => { const m = new Map<string, number>(); for (const n of list) m.set(same(n), (m.get(same(n)) ?? 0) + 1); return m }
  const take = (m: Map<string, number>, n: Note) => { const k = same(n), c = m.get(k) ?? 0; if (c) m.set(k, c - 1); return c > 0 }
  const kept = count(mine), old = count(before)
  const removed = count(before.filter(n => !take(kept, n)))
  const added = mine.filter(n => !take(old, n))
  return [...theirs.filter(n => !take(removed, n)), ...added]
}

/** Finds the picked notes again after the list has changed, by what they are. */
export function find(before: Note[], picked: Picked, now: Note[]): Picked {
  if (before === now || !picked.size) return picked
  const wanted = new Map<string, number>(), out = new Set<number>()
  for (const i of picked) if (before[i]) { const k = same(before[i]); wanted.set(k, (wanted.get(k) ?? 0) + 1) }
  now.forEach((n, i) => { const k = same(n), c = wanted.get(k) ?? 0; if (c) { wanted.set(k, c - 1); out.add(i) } })
  return out
}
