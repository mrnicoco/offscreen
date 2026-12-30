// Calculates one render, a slice at a time. It is a Durable Object of its own, so that a render never holds up the studio,
// and each slice begins with a message, because Cloudflare allows 30 seconds of calculation after each. The messages come
// over one connection: between separate requests Cloudflare can put an empty renderer in the place of this one.
import { DurableObject } from 'cloudflare:workers'
import type { Obj } from '../src/address.ts'
import { inLibrary, wavHead, wavLength, write24 } from '../src/files.ts'
import { Ear, type Heard, type Listening, type Note } from '../src/hearing.ts'
import { type Measure, Meter, Sections } from '../src/loudness.ts'
import { Engine, EngineMistake } from '../../engine/wasm/engine.ts'
import { lead, type Stream, Streams } from './stream.ts'
import { startEngine } from './wasm.ts'
import type { Section } from '../src/store.ts'
import type { Env } from './worker.ts'

const second = 48000, slice = 10 * second, block = 4800
const whole = 5.5e6                             // bytes of one part, above the smallest that R2 takes. Only one is in memory
// What the last render on this machine used, for the next one. Without this, several renders in a row fill the memory before the
// garbage collector runs. An engine that starts in a memory of zeros is a new one.
type Room = { engine: WebAssembly.Memory; part: Uint8Array }
let spare: Room | undefined, renders = 0
function takeRoom(): Room {
  const room = spare ?? { engine: new WebAssembly.Memory({ initial: 256, maximum: 32768 }), part: new Uint8Array(whole + block * 6) }  // as in engine/wasm/build.sh
  spare = undefined
  new Uint8Array(room.engine.buffer).fill(0)
  return room
}
function leave(room: Room) { if (room.engine.buffer.byteLength < 40e6) spare = room }  // the memory of an engine never shrinks

const memory = 60e6                             // of the 128 MB that a Durable Object has, for recordings as 32-bit float
// `files` are those that are heard, `streams` the recordings of its plugins, and `named` all that the project names.
export type Work = { id: string; project: Obj; name: string; from: number; to: number; files: string[]; streams: Stream[]; named: string[]; alone: string; headphones: boolean; listen?: Listening; sections?: Section[] }  // `sections` count from the start of the render, and then no file is kept
type Running = { room: Room; engine: Engine; streams: Streams; at: number; early: number; upload?: R2MultipartUpload; parts: R2UploadedPart[]; meter: Meter; ear?: Ear; sections?: Sections; left: number; filled: number }

export type Done = { measured: Measure; heard?: Heard; sections?: Measure[] }
export type Answer = { size?: number; renders?: number; mistake?: string; error?: string; done?: Done; picture?: string }  // the picture of `heard`, in base64

export class Renderer extends DurableObject<Env> {
  #now: Running | undefined

  // The first message is the Work, and "next" asks for each slice.
  override async fetch(): Promise<Response> {
    const { 0: theirs, 1: ours } = new WebSocketPair()
    ours.accept()
    ours.addEventListener('message', async ({ data }) => {
      let answer: Answer
      try {
        if (data === 'next') {
          const done = await this.#next(), { spectrogram, ...heard } = done?.heard ?? {}
          answer = done ? { done: { ...done, ...(done.heard ? { heard } : {}) }, ...(spectrogram ? { picture: Buffer.from(spectrogram).toString('base64') } : {}) } : {}
        } else answer = await this.#start(JSON.parse(data as string) as Work)
      } catch (e) { console.error(e); answer = { error: e instanceof Error ? e.message : String(e) } }
      try { ours.send(JSON.stringify(answer)) } catch { /* the studio is gone */ }
    })
    ours.addEventListener('close', () => { const now = this.#now; this.#now = undefined; void now?.upload?.abort().catch(() => {}) })
    return new Response(null, { status: 101, webSocket: theirs })
  }

  async #start({ id, project, name, from, to, files, streams: played, named, alone, headphones, listen, sections }: Work): Promise<Answer> {
    const room = takeRoom(), engine = await startEngine(room.engine)
    const streams = new Streams(this.env.FILES, engine, id), rest: string[] = []
    for (const s of played) if (!await streams.add(project, s) && !rest.includes(s.file)) rest.push(s.file)
    let used = streams.memory
    engine.ask({ do: 'give', names: named.map(f => `${id}/${f}`) })
    for (const f of [...files, ...(rest.length ? ['baked/index.json', ...rest] : [])]) {
      const found = await this.env.FILES.get(inLibrary(f) ? f : `${id}/${f}`)
      if (!found) continue
      const bytes = new Uint8Array(await found.arrayBuffer())
      if (f.endsWith('.wav')) { const { frames, sides } = wavLength(f, bytes, bytes.length); used += frames * 4 * Math.min(2, sides) }
      if (used > memory) return leave(room), { mistake: `the recordings of this part need more than ${memory / 1e6} MB, which is all the room that Cloudflare has for them. Render one "track" at a time, or play it in the browser` }
      engine.ask({ do: 'give', name: `${id}/${f}` }, bytes)
    }
    const left = Math.round((to - from) * second), size = left * 6 + 44
    const early = streams.memory ? Math.min(from, lead) : 0, at = Math.round((from - early) * second)
    let ear: Ear | undefined
    try {
      if (listen) ear = new Ear(listen, from, left, engine.ask({ do: 'notes', project, folder: id, alone }).reply.notes as Note[])
      await streams.ready(at)
      engine.ask({ do: 'load', project, folder: id, seconds: at / second, alone, ...(headphones ? { listen: 'headphones' } : {}) })
    } catch (e) { if (e instanceof EngineMistake) return leave(room), { mistake: e.message }; throw e }
    if (!sections) room.part.set(wavHead(left))
    this.#now = { room, engine, streams, at, early: Math.round(early * second), ...(sections ? { sections: new Sections(sections) } : { upload: await this.env.FILES.createMultipartUpload(`${id}/renders/${name}.wav`) }), parts: [], meter: new Meter(), ...(ear ? { ear } : {}), left, filled: 44 }
    return { size, renders: renders++ }
  }

  // Calculates the next slice, and gives the measurements after the last one.
  async #next(): Promise<Done | undefined> {
    const now = this.#now
    if (!now) throw new Error('nothing was started')
    try {
      if (now.early) {  // nobody hears this part
        while (now.early) {
          const frames = Math.min(block, now.early, await now.streams.ready(now.at) - now.at)
          now.engine.passing({ do: 'render', frames }); now.early -= frames; now.at += frames
        }
        return
      }
      const frames = Math.min(slice, now.left)
      for (let done = 0; done < frames;) {
        const sound = now.engine.passing({ do: 'render', frames: Math.min(block, frames - done, await now.streams.ready(now.at) - now.at) })
        for (let i = 1; i < sound.length; i += 2) { now.meter.add(sound[i - 1], sound[i]); now.ear?.add(sound[i - 1], sound[i]); now.sections?.add(sound[i - 1], sound[i]) }
        if (now.upload) {
          now.filled = write24(sound, now.room.part, now.filled)
          if (now.filled >= whole) await this.#send(now, whole)  // all parts but the last have the same size
        }
        done += sound.length / 2; now.at += sound.length / 2
      }
      now.left -= frames
      if (now.left) return
      if (now.upload && now.filled) await this.#send(now, now.filled)
      await now.upload?.complete(now.parts)
      this.#now = undefined; leave(now.room)
      return { measured: now.meter.result(), ...(now.ear ? { heard: now.ear.result() } : {}), ...(now.sections ? { sections: now.sections.result() } : {}) }
    } catch (e) {
      this.#now = undefined
      await now.upload?.abort().catch(() => {})
      throw e
    }
  }

  async #send(now: Running, size: number) {
    now.parts.push(await now.upload!.uploadPart(now.parts.length + 1, now.room.part.subarray(0, size)))
    now.room.part.copyWithin(0, size, now.filled)
    now.filled -= size
  }
}
