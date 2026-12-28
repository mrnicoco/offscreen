// The instruments that all projects share. Their recordings are files of the library, such as "library/vsco-2/violin-a3.wav",
// and each instrument is a sampler that a project copies when it takes it.
import { isObj, type Json, Mistake, type Obj } from './address.ts'
import { inLibrary, soundsOf, usedFiles } from './files.ts'
import { fileName, type Projects, shared, validId } from './projects.ts'

export type Instrument = {
  id: string; name: string
  keys: [number, number]                      // the lowest and the highest that sounds
  switches: { key: number; name: string }[]   // keys that change how it is played
  zones: number; bytes: number
}
export type Pack = { id: string; name: string; licence?: string; url?: string; instruments: Instrument[] }

const index = 'index.json', most = 4e6
const text = (x: unknown, what: string, length = 200): string => { if (typeof x !== 'string' || !x || x.length > length) throw new Mistake(`${what} is a text of up to ${length} letters`); return x }

export class Library {
  #projects: Projects
  #packs: Promise<Pack[]> | undefined
  #turn: Promise<unknown> = Promise.resolve()  // one change at a time

  constructor(projects: Projects) { this.#projects = projects }

  packs(): Promise<Pack[]> {
    this.#packs ??= this.#read(index).then(x => (x ?? []) as Pack[])
    this.#packs.catch(() => { this.#packs = undefined })
    return this.#packs
  }

  async instrument(pack: string, id: string): Promise<{ name: string; source: Obj }> {
    const found = (await this.packs()).find(p => p.id === pack)?.instruments.find(i => i.id === id), file = found && await this.#read(`${pack}/${id}.json`)
    if (!file) throw new Mistake(`the library has no instrument "${pack}/${id}"`)
    return file as { name: string; source: Obj }
  }

  // Its recordings have to be there already, because then the engine can check it.
  add(pack: { id: string; name: string; licence?: string; url?: string }, instrument: { id: string; name: string; source: Obj }): Promise<Instrument> {
    return this.#inTurn(async () => {
      for (const id of [pack.id, instrument.id]) if (!validId.test(String(id))) throw new Mistake('an id has small letters, digits and dashes, 64 at most')
      const name = text(instrument.name, 'the name of an instrument'), title = text(pack.name, 'the name of a collection'), { source } = instrument
      if (!isObj(source) || source.type !== 'sampler') throw new Mistake('an instrument of the library is a sampler')
      for (const k of ['notes', 'placements', 'controls', 'midi']) if (k in source) throw new Mistake(`an instrument has no "${k}", which belong to the track that plays it`)
      const files = [...new Set(soundsOf(source))], here = new Map((await this.#projects.store.files(shared, pack.id)).map(f => [`${shared}/${pack.id}/${f.name}`, f.size]))
      if (!files.length) throw new Mistake('an instrument needs recordings')
      const missing = files.filter(f => !here.has(f))
      if (missing.length) throw new Mistake(`"${missing[0]}" has not arrived in this collection${missing.length > 1 ? `, and ${missing.length - 1} more` : ''}`)
      await this.#projects.sound.check(shared, { offscreen: 1, length_seconds: 1, tracks: [{ id: 'instrument', source }] })
      const known = { id: instrument.id, name, ...about(source), bytes: files.reduce((n, f) => n + here.get(f)!, 0) }
      await this.#write(`${pack.id}/${instrument.id}.json`, { name, source })
      await this.#change(packs => {
        const old = packs.find(p => p.id === pack.id)
        const now: Pack = { ...old, id: pack.id, name: title, ...(pack.licence ? { licence: text(pack.licence, 'the licence') } : {}), ...(pack.url ? { url: text(pack.url, 'the address', 500) } : {}),
          instruments: [...(old?.instruments ?? []).filter(i => i.id !== instrument.id), known].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })) }
        return [...packs.filter(p => p.id !== pack.id), now].sort((a, b) => a.name.localeCompare(b.name))
      })
      return known
    })
  }

  // Takes away one instrument, or all of a collection, with the recordings that nothing else needs.
  remove(pack: string, id?: string): Promise<void> {
    return this.#inTurn(async () => {
      const found = (await this.packs()).find(p => p.id === pack)
      if (!found || (id !== undefined && !found.instruments.some(i => i.id === id))) throw new Mistake(`the library has no "${id === undefined ? pack : `${pack}/${id}`}"`)
      const files = (await this.#projects.store.files(shared, pack)).map(f => f.name), kept = new Set<string>()
      if (id !== undefined) for (const i of found.instruments) if (i.id !== id) { kept.add(`${i.id}.json`); for (const f of soundsOf((await this.instrument(pack, i.id)).source)) kept.add(f.split('/').at(-1)!) }
      const gone = files.filter(f => !kept.has(f)), names = new Set(gone.map(f => `${shared}/${pack}/${f}`))
      const users = (await this.#projects.store.list()).filter(p => [...usedFiles(p.data)].some(f => inLibrary(f) && names.has(f)))
      if (users.length) throw new Mistake(`${users.map(p => `"${p.data.name ?? p.id}"`).join(', ')} still ${users.length > 1 ? 'play' : 'plays'} it. Take it out there first`)
      await this.#change(packs => packs.flatMap(p => p.id !== pack ? [p] : id === undefined ? [] : [{ ...p, instruments: p.instruments.filter(i => i.id !== id) }]).filter(p => p.instruments.length))
      await this.#projects.store.remove(shared, gone.map(f => `${pack}/${f}`))
    })
  }

  async #change(by: (packs: Pack[]) => Pack[]) {
    const packs = by(await this.packs())
    await this.#write(index, packs as unknown as Json)
    this.#packs = Promise.resolve(packs)
  }
  async #read(name: string): Promise<Json | undefined> {
    const found = await this.#projects.store.read(shared, name, size => ({ from: 0, to: size - 1 }))
    return typeof found === 'string' ? undefined : await new Response(found.body).json() as Json
  }
  async #write(name: string, content: Json) {
    const bytes = new TextEncoder().encode(JSON.stringify(content))
    if (bytes.length > most) throw new Mistake('this instrument is too large')
    await this.#projects.store.write(shared, name, new Blob([bytes]).stream(), { from: 0, length: bytes.length })
  }
  #inTurn<T>(job: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(job)
    this.#turn = result.catch(() => {})
    return result
  }
}

export function about(source: Obj): Pick<Instrument, 'keys' | 'switches' | 'zones'> {
  const groups = (source.groups ?? []) as Obj[], switches = new Map<number, string>()
  let low = 127, high = 0, zones = 0
  for (const g of groups) {
    if (typeof g.switch === 'number' && !switches.has(g.switch)) switches.set(g.switch, String(g.name ?? g.id))
    for (const z of (g.zones ?? []) as Obj[]) { const [a, b] = Array.isArray(z.keys) ? z.keys.map(Number) : [0, 127]; low = Math.min(low, a); high = Math.max(high, b); ++zones }
  }
  return { keys: [low, high], switches: [...switches].map(([key, name]) => ({ key, name })).sort((a, b) => a.key - b.key), zones }
}

// Checks the name of a recording on its way into the library.
export function soundPath(pack: string, name: string): string {
  if (!validId.test(pack)) throw new Mistake('the id of a collection has small letters, digits and dashes, 64 at most')
  if (!/^[a-z0-9][a-z0-9-]*\.wav$/.test(name)) throw new Mistake('a recording of the library is a WAV file, and its name has small letters, digits and dashes')
  return fileName(pack, name)
}
