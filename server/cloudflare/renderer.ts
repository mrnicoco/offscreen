// Calculates one render, a slice at a time. It is a Durable Object of its own, so that a render never holds up the studio,
// and each slice is a new request, because a request may only calculate for 30 seconds.
import { DurableObject } from 'cloudflare:workers'
import { Mistake, type Obj } from '../src/address.ts'
import { wavHead } from '../src/files.ts'
import { Ear, type Heard, type Listening, type Note } from '../src/hearing.ts'
import { type Measure, Meter, Sections } from '../src/loudness.ts'
import { Engine, EngineMistake } from '../../engine/wasm/engine.ts'
import { startEngine } from './wasm.ts'
import type { Section } from '../src/store.ts'
import type { Env } from './worker.ts'

const second = 48000, slice = 20 * second       // 5.8 MB, above the smallest part that R2 takes
const memory = 60e6                             // of the 128 MB that a Durable Object has, for recordings as 32-bit float
export type Work = { id: string; project: Obj; name: string; from: number; to: number; files: { name: string; frames: number }[]; alone: string; headphones: boolean; listen?: Listening; sections?: Section[] }  // `sections` count from the start of the render, and then no file is kept
type Running = { engine: Engine; upload?: R2MultipartUpload; parts: R2UploadedPart[]; meter: Meter; ear?: Ear; sections?: Sections; left: number; rest: Uint8Array }

export class Renderer extends DurableObject<Env> {
  #now: Running | undefined

  async start({ id, project, name, from, to, files, alone, headphones, listen, sections }: Work): Promise<{ size: number; mistake?: string }> {
    const size = files.reduce((n, f) => n + f.frames * 8, 0)
    if (size > memory) return { size: 0, mistake: `the recordings of this project need ${Math.round(size / 1e6)} MB, and Cloudflare has room for ${memory / 1e6} MB. Render it in the browser` }
    const engine = await startEngine()
    for (const f of files) {
      const found = await this.env.FILES.get(`${id}/${f.name}`)
      if (found) engine.ask({ do: 'give', name: `${id}/${f.name}` }, new Uint8Array(await found.arrayBuffer()))
    }
    const left = Math.round((to - from) * second), rest = wavHead(left)
    let ear: Ear | undefined
    try {
      if (listen) ear = new Ear(listen, from, left, engine.ask({ do: 'notes', project, folder: id, alone }).reply.notes as Note[])
      engine.ask({ do: 'load', project, folder: id, seconds: from, alone, ...(headphones ? { listen: 'headphones' } : {}) })
    } catch (e) { if (e instanceof EngineMistake) return { size: 0, mistake: e.message }; throw e }
    this.#now = { engine, ...(sections ? { sections: new Sections(sections) } : { upload: await this.env.FILES.createMultipartUpload(`${id}/renders/${name}.wav`) }), parts: [], meter: new Meter(), ...(ear ? { ear } : {}), left, rest }
    return { size: left * 6 + 44 }
  }

  // Calculates the next slice, and gives the measurements after the last one.
  async next(): Promise<{ measured: Measure; heard?: Heard; sections?: Measure[] } | undefined> {
    const now = this.#now
    if (!now) throw new Mistake('the render was interrupted. Start it again')
    const frames = Math.min(slice, now.left), out = new Uint8Array(now.rest.length + frames * 6)
    out.set(now.rest)
    for (let done = 0, at = now.rest.length; done < frames;) {
      const { sound } = now.engine.sound({ do: 'render', frames: Math.min(4800, frames - done) })
      for (let i = 0; i < sound.length; ++i) {
        const v = Math.round(Math.max(-1, Math.min(8388607 / 8388608, sound[i])) * 8388608)
        out[at++] = v; out[at++] = v >> 8; out[at++] = v >> 16
        if (i & 1) { now.meter.add(sound[i - 1], sound[i]); now.ear?.add(sound[i - 1], sound[i]); now.sections?.add(sound[i - 1], sound[i]) }
      }
      done += sound.length / 2
    }
    now.left -= frames
    const cut = now.left ? slice * 6 : out.length  // all parts but the last have the same size
    now.rest = out.slice(cut)
    if (now.upload) now.parts.push(await now.upload.uploadPart(now.parts.length + 1, out.subarray(0, cut)))
    if (now.left) return
    await now.upload?.complete(now.parts)
    this.#now = undefined
    return { measured: now.meter.result(), ...(now.ear ? { heard: now.ear.result() } : {}), ...(now.sections ? { sections: now.sections.result() } : {}) }
  }
}
