// Calculates sound with the engine as a WebAssembly module, inside a Durable Object.
import { Mistake, type Obj, type Op } from '../src/address.ts'
import { inLibrary, jobAt, usedFiles, wavLength } from '../src/files.ts'
import { shared } from '../src/projects.ts'
import type { Bake, MidiPart, RenderOptions, Sound } from '../src/store.ts'
import { Engine, EngineMistake } from '../../engine/wasm/engine.ts'
import module from '../../engine/wasm/dist/offscreen.wasm'
import type { Keep } from './keep.ts'
import type { Answer, Renderer, Work } from './renderer.ts'

export const startEngine = (memory?: WebAssembly.Memory) => Engine.start({
  ...(memory ? { wasmMemory: memory } : {}),
  instantiateWasm(imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) { done(new WebAssembly.Instance(module, imports)); return {} },
})

const longest = 15 * 60  // seconds of one render
const patience = 90_000   // milliseconds after which a render that was stopped does not begin a third time or more

export class Wasm implements Sound {
  #keep: Keep
  #renderers: DurableObjectNamespace<Renderer>
  #engine: Promise<Engine> | undefined
  #turn: Promise<unknown> = Promise.resolve()  // one render at a time, because each one needs much of the memory
  #lengths = new Map<string, { frames: number; rate: number }>()  // files never change, except the index of the bakes
  #given = new Set<string>()                                       // the recordings of the library, of which the engine only knows that they are there

  constructor(keep: Keep, renderers: DurableObjectNamespace<Renderer>) {
    this.#keep = keep; this.#renderers = renderers
    keep.gone = (id, name) => {
      if (id === shared) this.#given.clear()  // the engine is told anew, and explains what is missing
      if (this.#lengths.delete(`${id}/${name}`)) void this.#engine?.then(e => e.ask({ do: 'forget', name: `${id}/${name}` }))
    }
  }

  async #ask(command: Obj, data?: Uint8Array) {
    const engine = await (this.#engine ??= startEngine())
    try { return engine.ask(command, data) }
    catch (e) {
      if (e instanceof EngineMistake) throw new Mistake(e.message)
      this.#engine = undefined; this.#lengths.clear(); this.#given.clear()  // it broke down, so the next question gets a new one
      throw e
    }
  }
  async #bytes(id: string, name: string, most: number) {
    const found = await this.#keep.read(id, name, size => ({ from: 0, to: Math.min(size, most) - 1 }))
    return typeof found === 'string' ? undefined : { size: found.size, head: new Uint8Array(await new Response(found.body).arrayBuffer()) }
  }

  // Tells the engine how long the files of the project are, which is all it needs to check it.
  async #prepare(id: string, project: Obj) {
    await this.#give(id, usedFiles(project))
  }
  async #give(id: string, all: Iterable<string>) {
    const names = [...all], fresh = names.filter(n => inLibrary(n) && !this.#given.has(`${id}/${n}`)), there: string[] = []
    for (const n of fresh) if ((await this.#keep.arrived(shared, n.slice(shared.length + 1)))?.whole) there.push(`${id}/${n}`)
    if (there.length) await this.#ask({ do: 'give', names: there })
    for (const n of there) this.#given.add(n)
    for (const name of names) if (!inLibrary(name) && !this.#lengths.has(`${id}/${name}`)) {
      const file = await this.#bytes(id, name, 1 << 16)
      if (!file) continue  // the engine explains that it is missing
      const length = wavLength(name, file.head, file.size)
      await this.#ask({ do: 'give', name: `${id}/${name}`, ...length })
      this.#lengths.set(`${id}/${name}`, length)
    }
  }

  async job(id: string, project: Obj, path: string) {
    await this.#prepare(id, project)
    return jobAt((await this.#ask({ do: 'check', jobs: true, project, folder: id })).reply.bakes, path)
  }
  async check(id: string, project: Obj) { return (await this.#look(id, project)).bakes }
  // Checks the project, and finds the bakes that its plugin layers play now.
  async #look(id: string, project: Obj) {
    await this.#prepare(id, project)
    const ask = async () => ((await this.#ask({ do: 'check', project, folder: id })).reply.bakes ?? []) as Bake[]
    if (!(await ask()).length) { this.#keep.playing(id, []); return { bakes: [], streams: [] } }
    const file = await this.#bytes(id, 'baked/index.json', 1 << 20), index = JSON.parse(file ? new TextDecoder().decode(file.head) : '{}') as Record<string, string>
    if (file) await this.#ask({ do: 'give', name: `${id}/baked/index.json` }, file.head)
    await this.#give(id, [...(await ask()).map(b => b.key), ...Object.values(index)].map(key => `baked/${key}.wav`))
    const bakes = await ask()
    const streams = bakes.flatMap(b => b.state === 'missing' ? [] : [{ path: b.path, file: `baked/${b.state === 'ready' ? b.key : index[b.path]}.wav` }])
    this.#keep.playing(id, streams.map(s => s.file))
    return { bakes, streams }
  }
  async catalogue() { return (await this.#ask({ do: 'catalogue' })).reply as Obj }

  async importMidi(id: string, project: Obj, name: string, midi: Uint8Array, options: { seconds: number; ownTempo: boolean; track?: string }) {
    await this.#prepare(id, project)
    const { reply } = await this.#ask({ do: 'import-midi', project, folder: id, name, seconds: options.seconds, own_tempo: options.ownTempo, ...(options.track ? { track: options.track } : {}) }, midi)
    return { ops: reply.ops as Op[], remarks: ((reply.remarks ?? []) as string[]).join('\n') }
  }
  async exportMidi(id: string, project: Obj, part: MidiPart = {}) {
    await this.#prepare(id, project)
    return (await this.#ask({ do: 'export-midi', project, folder: id, ...part })).data
  }

  render(id: string, project: Obj, name: string, options: RenderOptions) {
    const result = this.#turn.then(() => this.#render(id, project, name, options))
    this.#turn = result.catch(() => {})
    return result
  }
  async #render(id: string, project: Obj, name: string, { from = 0, to, stems, track, headphones, listen, sections }: RenderOptions) {
    if (stems) throw new Mistake('separate files for each track are not available on Cloudflare. Render one "track" at a time')
    const { streams } = await this.#look(id, project)
    const begin = Math.round(from * 3000) / 3000, end = to ?? Number(project.length_seconds)  // the engine works in steps of 16 samples
    if (!(begin >= 0 && end > begin)) throw new Mistake('there is nothing to render between these times')
    if (end - begin > longest) throw new Mistake(`Cloudflare can render ${longest / 60} minutes at a time. Give a shorter part with "from" and "to"`)
    if (!sections) await this.#keep.room(Math.ceil((end - begin) * 288000) + 44, true)
    const needed = (await this.#ask({ do: 'files', project, folder: id, alone: track ?? '' })).reply.files as string[], named = [...usedFiles(project)].filter(f => this.#given.has(`${id}/${f}`) || this.#lengths.has(`${id}/${f}`))
    const files = [...new Set(needed)].filter(f => !streams.some(s => s.file === f))
    const work: Work = { ...(sections ? { sections: sections.map(s => ({ from: s.from - begin, to: s.to - begin })) } : {}), id, project, name, from: begin, to: end, files, streams, named, alone: track ?? '', headphones: headphones === true, ...(listen ? { listen } : {}) }
    const run = async () => {
      const socket = (await this.#renderers.get(this.#renderers.newUniqueId()).fetch('https://renderer/', { headers: { upgrade: 'websocket' } })).webSocket!
      let slices = 0, before = 0, answered: (a: Answer) => void, lost = (_: Error) => {}
      socket.accept()
      socket.addEventListener('message', e => answered(JSON.parse(e.data as string)))
      socket.addEventListener('close', e => lost(new Error(`the connection closed in slice ${slices} (${e.code} ${e.reason}), on a machine that had begun ${before} other renders`)))
      socket.addEventListener('error', e => lost(new Error(`the connection broke in slice ${slices} (${(e as ErrorEvent).message})`)))
      const ask = async (what: string) => {
        const late = setTimeout(() => lost(new Error(`no answer in slice ${slices}`)), 120_000)  // the other renders wait for this one
        const answer = await new Promise<Answer>((yes, no) => { answered = yes; lost = no; socket.send(what) }).finally(() => clearTimeout(late))
        if (answer.mistake) throw new Mistake(answer.mistake)
        if (answer.error) throw new Error(`${answer.error}, in slice ${slices}`)
        return answer
      }
      try {
        const { size, renders } = await ask(JSON.stringify(work))
        before = renders ?? 0
        for (;;) {
          ++slices
          const { done, picture } = await ask('next')
          if (done) return { size: size!, done: picture ? { ...done, heard: { ...done.heard, spectrogram: new Uint8Array(Buffer.from(picture, 'base64')) } } : done }
        }
      } finally { try { socket.close(1000) } catch { /* it is closed already */ } }
    }
    // Cloudflare can close a renderer at any time and says to try again, with longer and longer pauses.
    const again = async (): Promise<Awaited<ReturnType<typeof run>>> => {
      const began = Date.now()
      for (let tries = 1; ; ++tries) try { return await run() } catch (e) {
        if (e instanceof Mistake) throw e
        const why = e instanceof Error ? e.message : String(e)
        console.error(`render ${name}, try ${tries}: ${why}`)
        if (tries >= 5 || (tries > 1 && Date.now() - began > patience)) throw new Mistake(`Cloudflare stopped the render ${tries} times: ${why}. Try again in a minute, or a shorter part with "from" and "to"`)
        await new Promise(done => setTimeout(done, 1000 * 2 ** (tries - 1)))
      }
    }
    const { size, done } = await again()
    if (!sections) this.#keep.note(id, `renders/${name}.wav`, { size, have: size, upload: null, parts: '[]' })
    return { stems: [], ...done }
  }

  close() {}
}
