// The recordings of plugins for one render, a few seconds at a time. A long piece with many plugins has more of them than fit
// into the memory, but the engine only plays through them. So it gets them like a preview (see "piece" in engine/src/live.h).
import { isObj, type Json, type Obj } from '../src/address.ts'
import { wavHead } from '../src/files.ts'
import type { Engine } from '../../engine/wasm/engine.ts'

export type Stream = { path: string; file: string }
type Open = { path: string; key: string; start: number; frames: number }

const second = 48000, frame = 8, headSize = wavHead(0, true).length
const around = second / 2                        // frames before and after a window: a limiter hears a little earlier than it plays
const room = 24e6                                // bytes of one window, for all layers
export const lead = 12                           // seconds that a render from the middle plays before it, for its reverbs

// Where a layer begins, in samples from the start of the project. None if it plays in several places, as with clips or on a drum pad.
export function beginning(project: Obj, path: string): number | undefined {
  let list = project.tracks as Json, start = 0
  for (const id of path.split('/').slice(0, -1)) {
    const layer = (Array.isArray(list) ? list : []).find(x => isObj(x) && x.id === id) as Obj | undefined
    if (!layer || layer.clips !== undefined || (layer.source !== undefined && layer.children !== undefined)) return
    start = Math.round((start + Number(layer.start ?? 0)) * second / 16) * 16 / second  // the engine works in steps of 16 samples
    list = layer.children ?? []
  }
  return Math.round(start * second)
}

export class Streams {
  #files: R2Bucket; #engine: Engine; #id: string; #open: Open[] = []
  #to = -1  // the end of what the engine has
  constructor(files: R2Bucket, engine: Engine, id: string) { this.#files = files; this.#engine = engine; this.#id = id }

  // Whether the file can be read in pieces: the bakes of the plugin program are 32-bit float stereo at 48 kHz.
  async add(project: Obj, { path, file }: Stream): Promise<boolean> {
    const key = `${this.#id}/${file}`, start = beginning(project, path)
    if (start === undefined) return false
    const found = await this.#files.get(key, { range: { offset: 0, length: headSize } })
    if (!found) return false
    const head = new Uint8Array(await found.arrayBuffer()), frames = Math.floor((found.size - headSize) / frame), like = wavHead(frames, true)
    if (head.length < headSize || !like.every((b, i) => (i >= 4 && i < 8) || i >= 40 || b === head[i])) return false
    this.#open.push({ path, key, start, frames: Math.min(frames, Math.floor(new DataView(head.buffer).getUint32(40, true) / frame)) })
    return true
  }

  // The frames of one window.
  get #size() { return Math.max(second / 2, Math.min(10 * second, Math.floor((room / frame / this.#open.length - 2 * around) / 4800) * 4800)) }
  get memory() { return this.#open.length ? (this.#size + 2 * around) * frame * this.#open.length : 0 }

  // Makes the engine ready to play from `at`, in frames of the project, and tells until where.
  async ready(at: number): Promise<number> {
    if (!this.#open.length) return Infinity
    if (at < this.#to) return this.#to
    this.#to = at + this.#size
    for (const { path } of this.#open) this.#engine.ask({ do: 'piece', folder: this.#id, layer: path })  // the last window goes first
    for (const { path, key, start, frames } of this.#open) {
      const from = Math.max(0, at - around - start), to = this.#to + around - start, there = Math.min(to, frames)
      if (to <= from) continue
      if (there > from) {
        const found = await this.#files.get(key, { range: { offset: headSize + from * frame, length: (there - from) * frame } })
        if (!found) throw new Error(`${key} went away during the render`)
        this.#engine.ask({ do: 'piece', folder: this.#id, layer: path, from, frames: there - from }, new Uint8Array(await found.arrayBuffer()))
      }
      const silent = Math.max(from, there)
      if (to > silent) this.#engine.ask({ do: 'piece', folder: this.#id, layer: path, from: silent, frames: to - silent })
    }
    return this.#to
  }
}
