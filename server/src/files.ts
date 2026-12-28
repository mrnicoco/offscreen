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
  const b = Buffer.alloc(44), bytes = float ? 8 : 6, size = frames * bytes
  b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(float ? 3 : 1, 20); b.writeUInt16LE(2, 22)
  b.writeUInt32LE(48000, 24); b.writeUInt32LE(48000 * bytes, 28); b.writeUInt16LE(bytes, 32); b.writeUInt16LE(bytes * 4, 34); b.write('data', 36); b.writeUInt32LE(size, 40)
  return b
}
