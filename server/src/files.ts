// Finds out which files a project uses, and how long a WAV file is without reading its sound.
import { isObj, type Json, Mistake, type Obj } from './address.ts'
import type { Bake } from './store.ts'

export function usedFiles(x: Json, found = new Set<string>()): Set<string> {
  if (Array.isArray(x)) for (const y of x) usedFiles(y, found)
  else if (isObj(x)) {
    if ((x.type === 'file' || x.type === 'plugin') && typeof x.file === 'string') found.add(x.file)
    if (x.type === 'sampler') for (const file of soundsOf(x)) found.add(file)
    else for (const y of Object.values(x)) usedFiles(y, found)
  }
  return found
}

// The recordings of all zones of a sampler, which are many more than those that its notes play.
export function* soundsOf(sampler: Obj): Generator<string> {
  for (const g of Array.isArray(sampler.groups) ? sampler.groups : []) if (isObj(g))
    for (const z of Array.isArray(g.zones) ? g.zones : []) if (isObj(z) && typeof z.file === 'string') yield z.file
}
// The library is shared by all projects, so its files don't lie in their folders.
export const inLibrary = (file: string) => file.startsWith('library/')

// `head` is the beginning of the file, and `size` the size of all of it.
export function wavLength(name: string, head: Uint8Array, size: number): { frames: number; rate: number; sides: number } {
  const d = new DataView(head.buffer, head.byteOffset, head.byteLength), word = (at: number) => String.fromCharCode(...head.subarray(at, at + 4))
  if (head.length < 12 || word(0) !== 'RIFF' || word(8) !== 'WAVE') throw new Mistake(`${name} is not a WAV file`)
  let rate = 0, frame = 0, sides = 0
  for (let at = 12; at + 8 <= head.length;) {
    const length = d.getUint32(at + 4, true)
    if (word(at) === 'fmt ' && at + 24 <= head.length) { rate = d.getUint32(at + 12, true); sides = d.getUint16(at + 10, true); frame = sides * d.getUint16(at + 22, true) / 8 }
    if (word(at) === 'data' && rate && frame) return { frames: Math.floor(Math.min(length, size - at - 8) / frame), rate, sides }
    at += 8 + length + (length & 1)
  }
  throw new Mistake(`${name} holds no sound, or too much text before it`)
}

export function jobAt(bakes: Bake[] | undefined, path: string): Bake {
  const found = bakes?.find(b => b.path === path)
  if (!found) throw new Mistake(`there are no plugins at "${path}"`)
  return found
}

export function wavHead(frames: number, float = false): Uint8Array {  // 48 kHz stereo, in 24 bits or 32-bit float
  const out = new Uint8Array(44), b = new DataView(out.buffer), bytes = float ? 8 : 6, size = frames * bytes
  for (const [at, text] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const) out.set(new TextEncoder().encode(text), at)
  b.setUint32(4, 36 + size, true); b.setUint32(16, 16, true); b.setUint16(20, float ? 3 : 1, true); b.setUint16(22, 2, true)
  b.setUint32(24, 48000, true); b.setUint32(28, 48000 * bytes, true); b.setUint16(32, bytes, true); b.setUint16(34, bytes * 4, true); b.setUint32(40, size, true)
  return out
}
// Puts 32-bit samples into a file of 24 bits, from the byte `at` on, and returns where the next one goes.
export function write24(sound: Float32Array, out: Uint8Array, at: number): number {
  for (const x of sound) { const v = Math.round(Math.max(-1, Math.min(8388607 / 8388608, x)) * 8388608); out[at++] = v; out[at++] = v >> 8; out[at++] = v >> 16 }
  return at
}
