// Recording: notes are kept exactly where they were played, and each pass of the loop adds to the last.
import type { Control } from '../core/types.ts'
import { beatOf, shortest, tidy, type Note } from './notes.ts'

export class Recorder {
  readonly taken: Note[] = []
  readonly moved = new Map<string, [beat: number, value: number][]>()  // the pedal, the wheels and other controls, in the order they were moved
  #held = new Map<string, { note: Note; at: number }>()
  readonly length: number
  constructor(length: number) { this.length = length }

  /** A key goes down. `inside` is the place in the pattern, `now` a beat that keeps counting over the end of the loop. */
  press(key: string, pitch: number, velocity: number, inside: number, now: number, hit = false): Note {
    this.release(key, now)
    const beat = tidy(((inside % this.length) + this.length) % this.length)
    const note: Note = { beat, beats: 0.25, pitch, velocity }
    this.taken.push(note)
    if (!hit) this.#held.set(key, { note, at: now })
    return note
  }

  /** A key goes up. Notes don't go on over the end of the pattern, where the engine would cut them anyway. */
  release(key: string, now: number): void {
    const held = this.#held.get(key)
    if (!held) return
    this.#held.delete(key)
    held.note.beats = tidy(Math.max(shortest, Math.min(now - held.at, this.length - beatOf(held.note))))
  }

  /** A control moves, from 0 to 1. */
  control(id: string, value: number, inside: number): void {
    const points = this.moved.get(id) ?? [], beat = tidy(((inside % this.length) + this.length) % this.length), last = points.at(-1)
    if (last?.[0] === beat) last[1] = tidy(value); else points.push([beat, tidy(value)])
    this.moved.set(id, points)
  }

  /** Lets go of everything, for the end of a recording. */
  finish(now: number): Note[] {
    for (const key of [...this.#held.keys()]) this.release(key, now)
    return this.taken
  }
}

/** The pitch wheel from its two bytes, from 0 to 1, with its middle at rest. */
export function bendOf(low: number, high: number): number { const x = (low | high << 7) - 8192; return 0.5 + x / (x < 0 ? 16384 : 16382) }

/** What a control does at rest, which is also where it goes back to at the end of a pattern. */
const rest = (id: string) => (id === 'bend' ? 0.5 : 0)
const springs = (id: string) => id === 'bend' || id === 'pressure' || id === 'cc64'

/** The controls of a pattern after a recording. A control that was moved replaces what the pattern had for it. */
export function withControls(before: Control[] = [], moved: ReadonlyMap<string, [number, number][]>, length: number): Control[] {
  const out = before.filter(c => !moved.has(c.id))
  for (const [id, played] of moved) {
    // Each pass of the loop starts again at the front. The last one in which the control moved counts.
    const wrap = played.findLastIndex(([beat], i) => i > 0 && beat < played[i - 1]![0]), points = played.slice(Math.max(0, wrap)).map(([beat, value]): [number, number] => [beat, value])
    if (points[0]![0] > 0 && springs(id)) points.unshift([0, rest(id)])
    if (springs(id) && points.at(-1)![1] !== rest(id)) points.push([tidy(Math.max(points.at(-1)![0] + shortest / 8, length - shortest / 4)), rest(id)])
    out.push({ id, points })
  }
  return out
}

/** The keys of a computer keyboard: pads in the order of the rows, or an octave and a half of a piano. */
export const padLetters = 'asdfghjklqwertyuiop', pianoLetters = 'awsedftgyhujkolp'
export const letterFor = (index: number, drums: boolean) => (drums ? padLetters : pianoLetters)[index]?.toUpperCase() ?? ''
