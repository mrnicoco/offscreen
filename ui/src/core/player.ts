// What plays the project. The rest of the interface only knows `Player`, so the sound can come from the server
// (streamed.ts) or be calculated in this browser, and either can be exchanged for the other.
import type { Measure } from '../../../server/src/loudness.ts'
import type { Op, Project } from './types.ts'

export type Range = { from: number; to: number }
export type Listen = { solo?: string[]; mute?: string[] }
export type Waveform = { rate: number; peaks: ArrayLike<number> }  // 0 to 1, `rate` of them in a second

export interface Player {
  load(project: Project): void           // the project as it is kept, after every edit
  try(ops: Op[]): void                   // heard until the next load or an empty try
  play(): void
  pause(): void
  seek(seconds: number): void
  loop(range: Range | null): void
  listen(only: Listen): void
  headphones?(on: boolean): void         // every track from its place around the head, or the stereo mix
  strike(at: string, pitch: number, velocity: number, seconds: number): () => void  // plays at once, and returns how to let go
  waveform(at: string): Promise<Waveform>  // of a layer, from its own start
  now(): number                          // the moment of the film that is heard
  peak(at: string): number               // in dB, of what is heard now
  reduction(at: string): number          // in dB, by how much a compressor or limiter holds back now
  baked?(): void                         // a plugin layer has a new recording
  // What the studio PC plays right now is heard instead of the recording, from a sample of the layer, until `dropPieces`.
  piece?(layer: string, from: number, frames: number, sound?: Float32Array): void
  dropPieces?(layer: string): void
  // Writes the sound as a file on this computer. Only where the sound is calculated here.
  write?(part: { from?: number; to?: number; headphones?: boolean }, told: (done: number) => void): Promise<{ file: Blob; measured: Measure }>
  close(): void
}
export type PlayerEvents = { mistake(message: string): void; playing(on: boolean): void }
