// What the server needs from the machine it runs on: a place that keeps things, and an engine that calculates sound.
// disk.ts and native.ts are for a computer, and the cloudflare folder is for Cloudflare.
import type { Obj, Op } from './address.ts'
import type { Heard, Listening } from './hearing.ts'
import type { Measure } from './loudness.ts'

export type Edit = { n: number; at: string; by: string; label: string; ops: Op[]; back: Op[]; undoes?: number[] }
export type Bytes = ReadableStream<Uint8Array>
export type Part = { size: number; from: number; to: number; body: Bytes }  // bytes `from` to `to`, both included, of `size`

export interface Store {
  list(): Promise<{ id: string; data: Obj; changed: string }[]>
  open(id: string): Promise<{ data: Obj; edits: Edit[] } | undefined>
  create(id: string, data: Obj): Promise<boolean>              // false if the project exists already
  keep(id: string, edit: Edit, data: Obj): Promise<void>       // the edit and the project after it, both or none

  // Files of a project, such as "recordings/rain.wav". A file exists once all of it has arrived.
  arrived(id: string, name: string): Promise<{ size: number; whole: boolean } | undefined>
  // Adds `length` bytes from the place `from` on. Without a `size` this is the whole file. Parts have equal sizes, from 5 to 90 MB, except the last.
  write(id: string, name: string, body: Bytes, part: { from: number; length?: number; size?: number }): Promise<{ size: number; whole: boolean }>
  // `range` picks the part once the size is known, or refuses with undefined.
  read(id: string, name: string, range: (size: number) => { from: number; to: number } | undefined): Promise<Part | 'nothing' | 'outside'>
  files(id: string, folder: string): Promise<{ name: string; size: number }[]>  // those that are whole, with their names from the folder on
  remove(id: string, names: string[]): Promise<void>

  loadAccess(): Promise<string | undefined>
  saveAccess(text: string): Promise<void>
}

// `track` is the address of one track, group, bus or layer to hear by itself: after its effects, level and pan, before the
// groups around it and the master. A mute or a solo in the project does not matter then.
// With `headphones`, every track is heard from its place around the head.
// With `sections`, each of them is measured by itself and no file is kept. Their times are seconds of the project.
export type Section = { from: number; to: number }
export type RenderOptions = { from?: number; to?: number; stems?: boolean; track?: string; headphones?: boolean; listen?: Listening; sections?: Section[] }

// A layer that plays plugins of another computer. Its sound is the file "baked/<key>.wav". While that is missing, the sound
// from before plays ("old"), or nothing ("missing"), and `job` tells the other computer what to play (see engine/README.md).
export type Bake = { path: string; key: string; state: 'ready' | 'old' | 'missing'; job?: Obj }
export type MidiPart = { track?: string; pattern?: string }

export interface Sound {
  check(id: string, project: Obj): Promise<Bake[]>             // throws a Mistake that explains what is wrong
  job(id: string, project: Obj, path: string): Promise<Bake>   // of a plugin layer, with its job, also if its bake is ready
  catalogue(): Promise<Obj>
  importMidi(id: string, project: Obj, name: string, midi: Uint8Array, options: { seconds: number; ownTempo: boolean; track?: string }): Promise<{ ops: Op[]; remarks: string }>
  exportMidi(id: string, project: Obj, part?: MidiPart): Promise<Uint8Array>
  render(id: string, project: Obj, name: string, options: RenderOptions): Promise<{ stems: string[]; measured: Measure; heard?: Heard; sections?: Measure[] }>  // into "renders/<name>.wav"
  // One drum pad, key or layer as a WAV file, and the peaks of a layer from 0 to 1. Without them, the page calculates these itself.
  strike?(id: string, project: Obj, what: { at: string; pitch?: number; velocity: number; seconds: number }): Promise<Uint8Array>
  waveform?(id: string, project: Obj, at: string): Promise<{ rate: number; peaks: number[] }>
  close(): void
}
