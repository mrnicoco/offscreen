// Keeps the projects open, changes them and remembers each edit.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { apply, isObj, type Json, Mistake, type Obj, type Op, untouched } from './address.ts'
import type { Listening } from './hearing.ts'
import { inLibrary, soundsOf, usedFiles } from './files.ts'
import type { Measure } from './loudness.ts'
import type { Bake, Edit, RenderOptions, Section, Sound, Store } from './store.ts'

export const shared = 'library'  // where the store keeps the instruments, next to the projects
export const validId = /^[a-z0-9][a-z0-9-]{0,63}$/
const validFile = /^[\p{L}\p{N}_][\p{L}\p{N}_ .()+-]{0,120}$/u

// The name of a file inside its project, checked.
export function fileName(...parts: string[]): string {
  for (const p of parts) if (!validFile.test(p)) throw new Mistake(`"${p}" can't be the name of a file`)
  return parts.join('/')
}

// The files that a project uses can only come from its own folder, or from the library.
function checkFiles(x: Json) {
  const own = (file: Json | undefined) => {
    if (typeof file === 'string' && !file.split('/').every(p => validFile.test(p))) throw new Mistake(`"${file}" is not a file of this project`)
  }
  if (Array.isArray(x)) for (const y of x) checkFiles(y)
  else if (isObj(x)) {
    if (x.type === 'file' || x.type === 'plugin') own(x.file)
    if (x.type === 'sampler') for (const file of soundsOf(x)) own(file)
    if ('plugin' in x) own(x.state)
    if (isObj(x.film)) own(x.film.file)
    for (const y of Object.values(x)) checkFiles(y)
  }
}

export class Project extends EventEmitter<{ edit: [Edit]; bakes: [Bake[]] }> {
  readonly id: string
  data: Obj
  edits: Edit[]
  bakes: Bake[] | undefined  // the layers that play plugins of another computer
  #store: Store
  #sound: Sound
  #turn: Promise<unknown> = Promise.resolve()

  constructor(id: string, data: Obj, edits: Edit[], store: Store, sound: Sound) {
    super()
    this.setMaxListeners(0)
    this.id = id; this.data = data; this.edits = edits; this.#store = store; this.#sound = sound
  }

  // Does all the operations or none.
  edit(by: string, label: string, ops: Op[]): Promise<Edit> { return this.#inTurn(() => this.#change(by, label, ops)) }

  // Takes back one edit and leaves the others. Refuses if a later edit changed the same place, unless `force` is true.
  undo(by: string, n: number, force = false): Promise<Edit> {
    return this.#inTurn(() => {
      const edit = this.edits.find(e => e.n === n)
      if (!edit) throw new Mistake(`there is no edit ${n}`)
      if (this.edits.some(e => e.undoes?.includes(n) && !this.#isUndone(e.n))) throw new Mistake(`edit ${n} is already undone`)
      if (!force && !edit.ops.every((op, i) => this.#hidden(edit, i) || untouched(this.data, op)))
        throw new Mistake(`a later edit changed the same place as edit ${n}. Undo that one first, or force this one and lose the later change`)
      const [, was, plain] = /^(Undo|Redo): (.*)$/s.exec(edit.label) ?? [], label = edit.undoes && was ? `${was === 'Undo' ? 'Redo' : 'Undo'}: ${plain}` : `Undo: ${edit.label}`
      return this.#change(by, label, [...edit.back].reverse(), [n])
    })
  }

  // Goes back to how the project was right after edit `n`, as a new edit. 0 is the beginning.
  restore(by: string, n: number): Promise<Edit> {
    return this.#inTurn(() => {
      const later = this.edits.filter(e => e.n > n)
      if (!later.length || n < 0) throw new Mistake(`there is nothing after edit ${n}`)
      return this.#change(by, `Restore the version of edit ${n}`, later.reverse().flatMap(e => [...e.back].reverse()))
    })
  }

  #isUndone(n: number): boolean { return this.edits.some(e => e.undoes?.includes(n) && !this.#isUndone(e.n)) }
  // Whether a later operation of the same edit changed the same place, so that this one is not visible.
  #hidden(edit: Edit, i: number): boolean {
    const place = (op: Op) => op.op === 'add' ? `${op.to}/${op.item.id ?? ''}` : op.op === 'move' ? op.to : op.at
    return edit.ops.slice(i + 1).some(later => place(later).startsWith(place(edit.ops[i])) || (later.op === 'move' && later.at.startsWith(place(edit.ops[i]))))
  }

  #inTurn<T>(job: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(job)
    this.#turn = result.catch(() => {})
    return result
  }

  async #change(by: string, label: string, ops: Op[], undoes?: number[]): Promise<Edit> {
    if (!ops.length) throw new Mistake('there is nothing to change')
    const draft = structuredClone(this.data)
    const done: Op[] = [], back: Op[] = []
    for (const op of ops) {
      const step = apply(draft, op)
      done.push(step.done); back.push(structuredClone(step.back))
    }
    checkFiles(draft)
    const bakes = await this.#sound.check(this.id, draft)
    const n = (this.edits.at(-1)?.n ?? lastOf(this.data)) + 1
    const edit: Edit = { n, at: new Date().toISOString(), by, label, ops: done, back, ...(undoes ? { undoes } : {}) }
    draft.history = { last: n }
    await this.#store.keep(this.id, edit, draft)
    this.edits.push(edit)
    this.data = draft
    this.emit('edit', edit)
    this.#learn(bakes)
    return edit
  }

  // Looks again at which plugin layers have their sound: when somebody starts to follow them, and after a bake has arrived.
  recheck(): Promise<Bake[]> { return this.#inTurn(async () => this.#learn(await this.#sound.check(this.id, this.data))) }
  // Waits for the edits that were asked for before.
  settled(): Promise<void> { return this.#inTurn(async () => {}) }
  #learn(bakes: Bake[]): Bake[] {
    const changed = JSON.stringify(bakes) !== JSON.stringify(this.bakes ?? [])
    this.bakes = bakes
    if (changed) this.emit('bakes', bakes)
    return bakes
  }
}

export const lastOf = (data: Obj) => (isObj(data.history) && typeof data.history.last === 'number' ? data.history.last : 0)

export class Projects {
  readonly store: Store
  readonly sound: Sound
  opened: ((project: Project) => void) | undefined  // called once for each project that is opened, by a page or by Claude
  #open = new Map<string, Promise<Project>>()

  constructor(store: Store, sound: Sound) { this.store = store; this.sound = sound }

  async list(): Promise<{ id: string; name: string; seconds: number; changed: string }[]> {
    return (await this.store.list()).map(({ id, data, changed }) => ({ id, name: String(data.name ?? id), seconds: Number(data.length_seconds), changed }))
      .sort((a, b) => b.changed.localeCompare(a.changed))
  }

  get(id: string): Promise<Project> {
    if (!validId.test(id)) return Promise.reject(new Mistake(`"${id}" can't be the id of a project`))
    let project = this.#open.get(id)
    if (!project) {
      project = this.store.open(id).then(found => {
        if (!found) throw new Mistake(`there is no project "${id}"`)
        const project = new Project(id, found.data, found.edits, this.store, this.sound)
        this.opened?.(project)
        return project
      })
      project.catch(() => this.#open.delete(id))
      this.#open.set(id, project)
    }
    return project
  }

  async create(id: string, data: Obj): Promise<Project> {
    if (!validId.test(id)) throw new Mistake('the id of a project has small letters, digits and dashes, 64 at most')
    if (id === shared) throw new Mistake(`"${shared}" is the place of the instruments, so choose another id`)
    checkFiles(data)
    await this.sound.check(id, data)
    if (!(await this.store.create(id, data))) throw new Mistake(`there is already a project "${id}"`)
    return this.get(id)
  }

  // Adds a MIDI file as a group at `seconds`, or as a pattern on `track`. An empty project also takes its tempo and time signatures.
  async importMidi(project: Project, by: string, name: string, midi: Uint8Array, options: { seconds: number; ownTempo: boolean; track?: string }): Promise<{ edit: Edit; remarks: string }> {
    // The engine names the new group after the file.
    const plain = name.replace(/\.midi?$/i, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'midi'
    const { ops, remarks } = await this.sound.importMidi(project.id, project.data, plain, midi, options)
    return { edit: await project.edit(by, `Import ${name}`, ops), remarks }
  }

  // Calculates a part of the film into WAV files, and gives their addresses on this server.
  // `waiting` are the plugin layers that are silent or play an older sound, because the other computer has not sent the new one.
  async render(project: Project, { analysis = false, spectrogram = false, ...options }: Omit<RenderOptions, 'listen'> & Partial<Listening>) {
    if (options.track && options.stems) throw new Mistake('choose either one "track" or all "stems"')
    if (options.headphones && options.stems) throw new Mistake('"stems" are the tracks before they get their place, so choose either "stems" or "headphones"')
    const data = project.data, from = options.from ?? 0, time = (x: number) => String(Math.round(x * 100) / 100)
    const title = `${data.name ?? project.id} - ${options.track ?? 'whole mix'} ${options.headphones ? '- headphones ' : ''}- ${time(from)} to ${time(options.to ?? Number(data.length_seconds))} s`
    const name = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${randomUUID().slice(0, 4)}`
    const waiting = (await this.sound.check(project.id, data)).filter(b => b.state !== 'ready').map(({ path, state }) => ({ path, state }))
    const { stems, measured, heard } = await this.sound.render(project.id, data, name, { ...options, ...(analysis || spectrogram ? { listen: { analysis, spectrogram, title } } : {}) })
    const address = (file: string) => `/files/${project.id}/renders/${file.split('/').map(encodeURIComponent).join('/')}`
    return { file: address(`${name}.wav`), stems: stems.map(s => address(`${name}/${s}`)), measured, waiting, heard }
  }

  // Makes a project of its own with the same content, recordings, film, plugin sounds and bakes. Its history begins anew.
  async copy(project: Project, by: string, id: string, name: string): Promise<Project> {
    await project.settled()
    const { history, tracks = [], master = {}, ...rest } = structuredClone(project.data), old = project.data
    const bakes = await this.sound.check(project.id, old), names = usedFiles(old)
    const states = (x: Json) => { if (Array.isArray(x)) x.forEach(states); else if (isObj(x)) { if ('plugin' in x && typeof x.state === 'string') names.add(x.state); Object.values(x).forEach(states) } }
    states(tracks); states(master)
    if (isObj(old.film) && typeof old.film.file === 'string') names.add(old.film.file)
    if (bakes.length) {
      const index = await this.store.read(project.id, 'baked/index.json', size => ({ from: 0, to: size - 1 }))
      if (typeof index !== 'string') {
        names.add('baked/index.json')
        for (const key of Object.values(await new Response(index.body).json() as Record<string, string>)) names.add(`baked/${key}.wav`)
      }
      for (const b of bakes) if (b.state === 'ready') names.add(`baked/${b.key}.wav`)
    }
    // The tracks come last, because the engine only accepts them when their files are there.
    const copy = await this.create(id, { ...rest, name, master: {}, tracks: [] })
    try {
      for (const file of names) if (!inLibrary(file)) await this.#copyFile(project.id, id, file)
      await copy.edit(by, `Copy of ${old.name ?? project.id}`, [{ op: 'set', at: 'master', value: master }, { op: 'set', at: 'tracks', value: tracks }])
    } catch (e) { throw e instanceof Mistake ? new Mistake(`the project "${id}" was made, but it is still empty: ${e.message}`) : e }
    return copy
  }
  async #copyFile(from: string, to: string, name: string) {
    const most = 50e6
    for (let at = 0, size = 1; at < size;) {
      const part = await this.store.read(from, name, size => ({ from: at, to: Math.min(size, at + most) - 1 }))
      if (typeof part === 'string') return  // a bake that made room for others, for example
      size = part.size
      await this.store.write(to, name, part.body, { from: at, length: part.to - at + 1, size })
      at = part.to + 1
    }
  }

  // Measures tracks and the whole mix ("") over the same sections. It stops after `patience` ms, and `left` are those it did not reach.
  async measure(project: Project, tracks: string[], sections: Section[], patience = 45_000) {
    const data = project.data, begun = Date.now(), from = Math.min(...sections.map(s => s.from)), to = Math.max(...sections.map(s => s.to))
    const waiting = (await this.sound.check(project.id, data)).filter(b => b.state !== 'ready').map(({ path, state }) => ({ path, state }))
    const found: { track: string; levels: Measure[] }[] = []
    for (const track of tracks) {
      if (found.length && Date.now() - begun > patience) break
      const { sections: levels } = await this.sound.render(project.id, data, `measure-${randomUUID()}`, { from, to, sections, ...(track ? { track } : {}) })
      found.push({ track, levels: levels! })
    }
    return { found, left: tracks.slice(found.length), waiting }
  }

  close() { this.sound.close() }
}
