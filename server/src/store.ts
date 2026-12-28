// What the server needs from the machine it runs on: a place that keeps things, and an engine that calculates sound.
// disk.ts and native.ts are for a computer, and the cloudflare folder is for Cloudflare.
import type { Obj, Op } from './address.ts'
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

  loadAccess(): Promise<string | undefined>
  saveAccess(text: string): Promise<void>
}

export type RenderOptions = { from?: number; to?: number; stems?: boolean }

export interface Sound {
  check(id: string, project: Obj): Promise<void>               // throws a Mistake that explains what is wrong
  catalogue(): Promise<Obj>
  importMidi(id: string, project: Obj, name: string, midi: Uint8Array, options: { seconds: number; ownTempo: boolean; track?: string }): Promise<{ ops: Op[]; remarks: string }>
  exportMidi(id: string, project: Obj): Promise<Uint8Array>
  render(id: string, project: Obj, name: string, options: RenderOptions): Promise<{ stems: string[]; measured: Measure }>  // into "renders/<name>.wav"
  close(): void
}
