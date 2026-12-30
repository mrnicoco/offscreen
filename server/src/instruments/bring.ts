// Brings instruments of the free collections into the library, without a browser. Cloudflare allows 50 requests to the web for each
// question that the server answers, and Claude doesn't wait for long, so a large instrument arrives over several calls. Each one goes
// on from the recordings that are there.
import { Mistake, type Obj } from '../address.ts'
import type { Library } from '../library.ts'
import { shared } from '../projects.ts'
import type { Store } from '../store.ts'
import { addressIn, free, type Free } from './free.ts'
import { each, facts, type Folder, idFor, soundName } from './groups.ts'
import { recordingsOf, sfz } from './sfz.ts'

export type Offer = { pack: string; id: string; name: string; from: Free; file: string }
export const offers: Offer[] = free.flatMap(from => from.files.map(file => {
  const name = from.read(file.replace(/\.sfz$/i, ''))
  return { pack: idFor(from.name, 'instruments'), id: idFor(name, 'instrument'), name, from, file }
})).sort((a, b) => a.name.localeCompare(b.name))

export type Brought = { name: string; have: number; of: number; remarks: string[]; done: boolean }
type Limits = { web?: typeof fetch; requests?: number; ms?: number }

export class Bringer {
  #library: Library
  #store: Store
  #web: typeof fetch
  #requests: number
  #ms: number
  #busy: string | undefined

  constructor(library: Library, store: Store, { web = (...a) => fetch(...a), requests = 45, ms = 35_000 }: Limits = {}) {
    this.#library = library; this.#store = store; this.#web = web; this.#requests = requests; this.#ms = ms
  }

  async bring(pack: string, id: string): Promise<Brought> {
    const offer = offers.find(o => o.pack === pack && o.id === id)
    if (!offer) throw new Mistake(`no free collection has an instrument "${pack}/${id}". list_instruments with "free" shows them`)
    if (this.#busy) throw new Mistake(`"${this.#busy}" is still on its way. Bring one instrument at a time, and try again in a minute`)
    this.#busy = offer.name
    try { return await this.#bring(offer) } finally { this.#busy = undefined }
  }

  async #bring({ pack, id, name, from, file }: Offer): Promise<Brought> {
    const until = Date.now() + this.#ms
    let left = this.#requests
    const get = async (path: string): Promise<Blob> => {
      for (let again = true; ; again = false) {
        --left
        const r = await this.#web(addressIn(from, path)).catch((e: Error) => e)
        if (!(r instanceof Error) && r.ok) return r.blob()
        if (!(r instanceof Error)) await r.body?.cancel()
        if (!again || left < 1) throw new Mistake(`${path} can't be fetched: ${r instanceof Error ? r.message : `GitHub answered ${r.status}`}`)
      }
    }
    const text = await get(file), paths = await recordingsOf({ names: [file], read: async () => text }, file)
    const names = new Map<string, string>(), all = new Map(paths.map(path => [path, soundName(path, names)]))
    const here = new Map((await this.#store.files(shared, pack)).map(f => [f.name, f.size]))

    const missing = [...all].filter(([, sound]) => !here.has(sound)), before = missing.length
    let wrong: Error | undefined
    await each(missing, async ([path, sound]) => {
      if (wrong || left < 1 || Date.now() > until) return
      try {
        const recording = await get(path)
        await facts(recording, path)  // refuses what is not a recording, before it is kept
        await this.#store.write(shared, `${pack}/${sound}`, recording.stream(), { from: 0, length: recording.size })
        here.set(sound, recording.size)
      } catch (e) { wrong ??= e as Error }
    }, 4)
    const have = [...all.values()].filter(sound => here.has(sound)).length
    if (wrong && all.size - have === before) throw wrong  // nothing came, so another call would not help
    if (have < all.size) return { name, have, of: all.size, remarks: wrong ? [wrong.message] : [], done: false }

    const folder: Folder = { names: [file, ...paths], read: async path => (path === file ? text : this.#kept(`${pack}/${all.get(path)}`, here.get(all.get(path)!)!)) }
    const { source, remarks } = await sfz(folder)[0]!.make()
    for (const g of source.groups as Obj[]) for (const z of g.zones as Obj[]) z.file = `${shared}/${pack}/${z.file}`
    await this.#library.add({ id: pack, name: from.name, licence: from.licence, url: from.url }, { id, name, source })
    return { name, have, of: all.size, remarks, done: true }
  }

  // A recording of the library of which only the parts that are asked for are read, because all of them together don't fit in the memory.
  #kept(name: string, size: number): Blob {
    let from = 0, part = new Uint8Array()
    const read = async (a: number, b: number) => {
      if (a < from || b > from + part.length) {
        const found = await this.#store.read(shared, name, () => ({ from: a, to: Math.min(size, Math.max(b, a + 4096)) - 1 }))
        if (typeof found === 'string') throw new Error(`${name} is gone`)
        part = new Uint8Array(await new Response(found.body).arrayBuffer()); from = a
      }
      return part.slice(a - from, b - from).buffer
    }
    return { size, slice: (a = 0, b = size) => ({ arrayBuffer: () => read(a, Math.min(b, size)) }) } as unknown as Blob
  }
}
