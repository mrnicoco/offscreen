// Recording: notes are kept exactly where they were played, and each pass of the loop adds to the last.
import { beatOf, shortest, tidy, type Note } from './notes.ts'

export class Recorder {
  readonly taken: Note[] = []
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

  /** Lets go of everything, for the end of a recording. */
  finish(now: number): Note[] {
    for (const key of [...this.#held.keys()]) this.release(key, now)
    return this.taken
  }
}

/** The keys of a computer keyboard: pads in the order of the rows, or an octave and a half of a piano. */
export const padLetters = 'asdfghjklqwertyuiop', pianoLetters = 'awsedftgyhujkolp'
export const letterFor = (index: number, drums: boolean) => (drums ? padLetters : pianoLetters)[index]?.toUpperCase() ?? ''
