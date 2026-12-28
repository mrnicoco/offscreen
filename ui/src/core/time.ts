// Beats, bars, seconds and film time. A beat is a quarter note, and the tempo only changes in steps, like in the engine.
import type { Project } from './types.ts'

type Step = { beat: number; seconds: number; bpm: number }
type Bars = { beat: number; bar: number; beats: number; unit: number }  // from this beat on, a bar is beats/unit long

export type Grid = 'frame' | 'off' | number  // a number is a length in beats, and 'bar' lines come from the signatures

export class Tempo {
  readonly fps: number
  #steps: Step[] = []
  #bars: Bars[] = []

  constructor(project: Pick<Project, 'tempo' | 'signatures' | 'fps'>) {
    this.fps = project.fps ?? 24
    for (const { beat, bpm } of project.tempo?.length ? project.tempo : [{ beat: 0, bpm: 120 }])
      this.#steps.push({ beat, bpm, seconds: this.#steps.length ? this.seconds(beat) : 0 })
    for (const { beat, beats, unit } of project.signatures?.length ? project.signatures : [{ beat: 0, beats: 4, unit: 4 }]) {
      const last = this.#bars.at(-1)
      this.#bars.push({ beat, beats, unit, bar: last ? last.bar + Math.ceil((beat - last.beat) / this.#length(last) - 1e-9) : 0 })
    }
  }

  seconds(beat: number): number {
    const s = this.#steps.findLast(s => s.beat <= beat) ?? this.#steps[0]!
    return s.seconds + (beat - s.beat) * 60 / s.bpm
  }
  beats(seconds: number): number {
    const s = this.#steps.findLast(s => s.seconds <= seconds) ?? this.#steps[0]!
    return s.beat + (seconds - s.seconds) * s.bpm / 60
  }
  bpm(seconds: number): number { return (this.#steps.findLast(s => s.seconds <= seconds + 1e-9) ?? this.#steps[0]!).bpm }

  #length(b: Bars) { return b.beats * 4 / b.unit }
  #at(beat: number) { return this.#bars.findLast(b => b.beat <= beat + 1e-9) ?? this.#bars[0]! }

  // The bar that holds a beat: its number from 1, where it starts and how long it is, in beats.
  bar(beat: number): { bar: number; beat: number; beats: number; unit: number } {
    const b = this.#at(beat), n = Math.floor((beat - b.beat) / this.#length(b) + 1e-9)
    return { bar: b.bar + n + 1, beat: b.beat + n * this.#length(b), beats: this.#length(b), unit: b.unit }
  }
  // "12.3" is the third beat of bar 12.
  position(beat: number): string {
    const b = this.bar(beat)
    return `${b.bar}.${Math.floor((beat - b.beat) * b.unit / 4 + 1e-9) + 1}`
  }

  // Film time: minutes, seconds and frames.
  code(seconds: number): string {
    const frames = Math.max(0, Math.round(seconds * this.fps)), whole = Math.floor(frames / this.fps), two = (n: number) => String(n).padStart(2, '0')
    const hours = Math.floor(whole / 3600)
    return `${hours ? `${hours}:` : ''}${two(Math.floor(whole / 60) % 60)}:${two(whole % 60)}:${two(Math.round(frames - whole * this.fps))}`
  }
  frame(seconds: number): number { return Math.round(seconds * this.fps) / this.fps }

  // The nearest line of a grid, in seconds. Beats count from the start of the bar.
  snap(seconds: number, grid: Grid | 'bar'): number {
    if (grid === 'off') return seconds
    if (grid === 'frame') return this.frame(seconds)
    const beat = this.beats(seconds), b = this.bar(beat)
    if (grid === 'bar') return this.seconds(beat - b.beat < b.beats / 2 ? b.beat : b.beat + b.beats)
    return this.seconds(Math.min(b.beat + b.beats, b.beat + Math.round((beat - b.beat) / grid) * grid))
  }
}
