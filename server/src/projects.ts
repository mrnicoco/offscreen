// Keeps the projects. Each one is a folder with the project file, its recordings and the history of its edits.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { apply, isObj, type Json, Mistake, type Obj, type Op, untouched } from './address.ts'
import { command, Engine } from './engine.ts'

export type Edit = { n: number; at: string; by: string; label: string; ops: Op[]; back: Op[]; undoes?: number[] }

const validId = /^[a-z0-9][a-z0-9-]{0,63}$/
const validFile = /^[\p{L}\p{N}_][\p{L}\p{N}_ .()+-]{0,120}$/u

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

async function writeWhole(path: string, content: string | Buffer) {  // a crash leaves the old file or the new one
  const draft = `${path}.${randomUUID()}.new`
  try { await writeFile(draft, content); await rename(draft, path) }
  catch (e) { await rm(draft, { force: true }); throw e }
}

// A recording can only come from the folder of its project.
function checkFiles(x: Json) {
  if (Array.isArray(x)) for (const y of x) checkFiles(y)
  else if (isObj(x)) {
    if (x.type === 'file' && typeof x.file === 'string' && !x.file.split('/').every(p => validFile.test(p))) throw new Mistake(`"${x.file}" is not a file of this project`)
    for (const y of Object.values(x)) checkFiles(y)
  }
}

export class Project extends EventEmitter<{ edit: [Edit] }> {
  readonly id: string
  readonly folder: string
  data: Obj
  edits: Edit[]
  #checker: Engine
  #turn: Promise<unknown> = Promise.resolve()

  constructor(id: string, folder: string, data: Obj, edits: Edit[], checker: Engine) {
    super()
    this.setMaxListeners(0)
    this.id = id; this.folder = folder; this.data = data; this.edits = edits; this.#checker = checker
  }

  static async open(id: string, folder: string, checker: Engine): Promise<Project> {
    const data = JSON.parse(await readFile(join(folder, 'project.json'), 'utf8')) as Obj
    const path = join(folder, 'history.jsonl')
    const text = await readFile(path, 'utf8').catch(e => { if (missing(e)) return ''; throw e })
    const whole = text.slice(0, text.lastIndexOf('\n') + 1)
    if (whole !== text) await truncate(path, Buffer.byteLength(whole))  // the end of a line that was cut by a crash
    const edits = whole.split('\n').filter(Boolean).map(line => JSON.parse(line) as Edit)
    const last = lastOf(data)
    for (const e of edits) if (e.n > last) for (const op of e.ops) apply(data, op)  // the history is written first
    if (edits.length) data.history = { last: edits.at(-1)!.n }
    return new Project(id, folder, data, edits, checker)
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
      return this.#change(by, `Undo: ${edit.label}`, [...edit.back].reverse(), [n])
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

  file(name: string): string {
    if (!validFile.test(name)) throw new Mistake(`"${name}" can't be the name of a file`)
    return join(this.folder, name)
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
    await this.#checker.ask({ do: 'check', project: draft, folder: this.folder })
    const n = (this.edits.at(-1)?.n ?? lastOf(this.data)) + 1
    const edit: Edit = { n, at: new Date().toISOString(), by, label, ops: done, back, ...(undoes ? { undoes } : {}) }
    draft.history = { last: n }
    await appendFile(join(this.folder, 'history.jsonl'), JSON.stringify(edit) + '\n')
    this.edits.push(edit)
    this.data = draft
    await writeWhole(join(this.folder, 'project.json'), JSON.stringify(draft))
    this.emit('edit', edit)
    return edit
  }
}

const lastOf = (data: Obj) => (isObj(data.history) && typeof data.history.last === 'number' ? data.history.last : 0)

export class Projects {
  readonly folder: string
  readonly program: string
  #checker: Engine
  #open = new Map<string, Promise<Project>>()

  constructor(folder: string, program: string) {
    this.folder = folder; this.program = program
    this.#checker = new Engine(program, 1)
  }

  async list(): Promise<{ id: string; name: string; seconds: number; changed: string }[]> {
    await mkdir(this.folder, { recursive: true })
    const out = []
    for (const id of await readdir(this.folder)) {
      if (!validId.test(id)) continue
      const file = await stat(join(this.folder, id, 'project.json')).catch(() => undefined)
      if (!file) continue
      const { data } = await this.get(id)
      out.push({ id, name: String(data.name ?? id), seconds: Number(data.length_seconds), changed: file.mtime.toISOString() })
    }
    return out.sort((a, b) => b.changed.localeCompare(a.changed))
  }

  get(id: string): Promise<Project> {
    if (!validId.test(id)) return Promise.reject(new Mistake(`"${id}" can't be the id of a project`))
    let project = this.#open.get(id)
    if (!project) {
      project = Project.open(id, join(this.folder, id), this.#checker).catch(e => {
        this.#open.delete(id)
        throw missing(e) ? new Mistake(`there is no project "${id}"`) : e
      })
      this.#open.set(id, project)
    }
    return project
  }

  async create(id: string, data: Obj): Promise<Project> {
    if (!validId.test(id)) throw new Mistake('the id of a project has small letters, digits and dashes, 64 at most')
    checkFiles(data)
    const folder = join(this.folder, id)
    await this.#checker.ask({ do: 'check', project: data, folder })
    await mkdir(this.folder, { recursive: true })
    try { await mkdir(folder) } catch (e) { throw (e as NodeJS.ErrnoException).code === 'EEXIST' ? new Mistake(`there is already a project "${id}"`) : e }
    await writeWhole(join(folder, 'project.json'), JSON.stringify(data))
    return this.get(id)
  }

  // Adds a MIDI file as a group at `seconds`. An empty project also takes its tempo and time signatures.
  async importMidi(project: Project, by: string, name: string, midi: Buffer, seconds: number, ownTempo: boolean): Promise<{ edit: Edit; remarks: string }> {
    // The engine names the new group after the file.
    const plain = name.replace(/\.midi?$/i, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'midi'
    const work = join(project.folder, `.import-${randomUUID()}`), input = join(work, `${plain}.mid`), before = join(work, 'before.json'), after = join(work, 'after.json')
    await mkdir(work)
    try {
      await writeFile(input, midi)
      const old = project.data, empty = !(old.tracks as Json[]).length && !(old.patterns as Json[] | undefined)?.length
      await writeFile(before, JSON.stringify(old))
      const own = empty ? [] : ['--into', before, '--at', String(seconds), ...(ownTempo ? ['--own-tempo'] : [])]
      const remarks = (await command(this.program, ['import-midi', input, after, ...own])).split('\n').slice(1).join('\n').trim()
      const found = JSON.parse(await readFile(after, 'utf8')) as Obj
      const ops: Op[] = []
      if (empty) for (const key of ['tempo', 'signatures']) ops.push({ op: 'set', at: key, value: found[key] })
      if (Number(found.length_seconds) > Number(old.length_seconds)) ops.push({ op: 'set', at: 'length_seconds', value: found.length_seconds })
      const fresh = (list: string) => (found[list] as Obj[]).slice(((old[list] as Json[] | undefined) ?? []).length)
      for (const p of fresh('patterns')) ops.push({ op: 'add', to: 'patterns', item: p })
      for (const t of fresh('tracks')) ops.push({ op: 'add', to: 'tracks', item: empty ? t : { ...t, name } })
      return { edit: await project.edit(by, `Import ${name}`, ops), remarks }
    } finally { await rm(work, { recursive: true, force: true }) }
  }

  async exportMidi(project: Project): Promise<Buffer> {
    const input = join(project.folder, `.export-${randomUUID()}.json`), output = input.replace(/json$/, 'mid')
    try {
      await writeFile(input, JSON.stringify(project.data))
      await command(this.program, ['export-midi', input, output])
      return await readFile(output)
    } finally { await Promise.all([input, output].map(f => rm(f, { force: true }))) }
  }

  // Calculates a part of the film into a WAV file inside the "renders" folder of the project.
  async render(project: Project, options: { from?: number; to?: number; stems?: boolean }): Promise<{ file: string; stems: string[] }> {
    const name = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${randomUUID().slice(0, 4)}`
    const folder = join(project.folder, 'renders'), input = join(project.folder, `.render-${name}.json`)
    await mkdir(folder, { recursive: true })
    try {
      await writeFile(input, JSON.stringify(project.data))
      const args = ['render', input, join(folder, `${name}.wav`)]
      if (options.from !== undefined) args.push('--from', String(options.from))
      if (options.to !== undefined) args.push('--to', String(options.to))
      if (options.stems) args.push('--stems', join(folder, name))
      await command(this.program, args)
    } finally { await rm(input, { force: true }) }
    return { file: `${name}.wav`, stems: options.stems ? (await readdir(join(folder, name))).map(f => `${name}/${f}`) : [] }
  }

  close() { this.#checker.close() }
}
