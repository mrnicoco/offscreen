// Keeps the projects in the database of a Durable Object, and their files in R2.
import { Mistake, type Obj } from '../src/address.ts'
import type { Bytes, Edit, Store } from '../src/store.ts'

const forRenders = 1e9      // the oldest renders make room for new ones, because they can be calculated again
type File = { size: number; have: number; upload: string | null; parts: string }

export class Keep implements Store {
  #sql: SqlStorage
  #storage: DurableObjectStorage
  #files: R2Bucket
  #limit: number
  #onEdit: (id: string, edit: Edit) => void
  gone: (id: string, name: string) => void = () => {}  // called for each file that made room for others

  constructor(storage: DurableObjectStorage, files: R2Bucket, onEdit: (id: string, edit: Edit) => void, limit: number) {
    this.#storage = storage; this.#sql = storage.sql; this.#files = files; this.#onEdit = onEdit; this.#limit = limit
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS project (id TEXT PRIMARY KEY, data TEXT NOT NULL, changed TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS edit (project TEXT, n INTEGER, content TEXT NOT NULL, PRIMARY KEY (project, n)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS file (project TEXT, name TEXT, size INTEGER NOT NULL, have INTEGER NOT NULL, upload TEXT, parts TEXT NOT NULL, made TEXT NOT NULL, PRIMARY KEY (project, name)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS note (name TEXT PRIMARY KEY, content TEXT NOT NULL) WITHOUT ROWID;`)
  }

  async list() {
    return this.#sql.exec<{ id: string; data: string; changed: string }>('SELECT id, data, changed FROM project').toArray().map(p => ({ ...p, data: JSON.parse(p.data) as Obj }))
  }
  async open(id: string) {
    const [found] = this.#sql.exec<{ data: string }>('SELECT data FROM project WHERE id = ?', id)
    if (!found) return
    return { data: JSON.parse(found.data) as Obj, edits: this.#sql.exec<{ content: string }>('SELECT content FROM edit WHERE project = ? ORDER BY n', id).toArray().map(e => JSON.parse(e.content) as Edit) }
  }
  async create(id: string, data: Obj) {
    return tooLarge(() => this.#sql.exec('INSERT OR IGNORE INTO project VALUES (?, ?, ?)', id, JSON.stringify(data), new Date().toISOString()).rowsWritten > 0)
  }
  async keep(id: string, edit: Edit, data: Obj) {
    tooLarge(() => this.#storage.transactionSync(() => {
      this.#sql.exec('INSERT INTO edit VALUES (?, ?, ?)', id, edit.n, JSON.stringify(edit))
      this.#sql.exec('UPDATE project SET data = ?, changed = ? WHERE id = ?', JSON.stringify(data), edit.at, id)
    }))
    this.#onEdit(id, edit)
  }

  #file(id: string, name: string): File | undefined { return this.#sql.exec<File>('SELECT size, have, upload, parts FROM file WHERE project = ? AND name = ?', id, name).toArray()[0] }
  // Notes a file, or a part of it, once it is in R2.
  note(id: string, name: string, f: File) {
    this.#sql.exec('INSERT OR REPLACE INTO file VALUES (?, ?, ?, ?, ?, ?, ?)', id, name, f.size, f.have, f.upload, f.parts, new Date().toISOString())
  }

  async arrived(id: string, name: string) {
    const f = this.#file(id, name)
    return f && { size: f.have, whole: f.upload === null }
  }

  // Remembers which bakes a project plays now, because these never make room.
  playing(id: string, bakes: string[]) {
    const content = JSON.stringify(bakes), name = `playing/${id}`
    if ((this.#note(name) ?? '[]') !== content) this.#sql.exec('INSERT OR REPLACE INTO note VALUES (?, ?)', name, content)
  }
  #note(name: string) { return this.#sql.exec<{ content: string }>('SELECT content FROM note WHERE name = ?', name).toArray()[0]?.content }

  // Makes sure that `size` more bytes stay free of charge. The oldest renders go first, then the oldest bakes that no project
  // plays: the first can be calculated again, and the other computer can send the second again.
  async room(size: number, render = false) {
    const sum = (where: string) => Number(this.#sql.exec(`SELECT COALESCE(SUM(size), 0) AS n FROM file WHERE ${where}`).one().n)
    const full = () => sum('1') + size > this.#limit
    const oldest = (folder: string) => this.#sql.exec<{ project: string; name: string }>('SELECT project, name FROM file WHERE name LIKE ? AND upload IS NULL ORDER BY made', `${folder}/%.wav`).toArray()
    const drop = async ({ project, name }: { project: string; name: string }) => {
      this.#sql.exec('DELETE FROM file WHERE project = ? AND name = ?', project, name)
      this.gone(project, name)
      await this.#files.delete(`${project}/${name}`)
    }
    for (const old of oldest('renders')) {
      if (!full() && !(render && sum("name LIKE 'renders/%'") + size > forRenders)) break
      await drop(old)
    }
    if (full()) {
      const kept = new Set<string>()
      for (const { project } of this.#sql.exec<{ project: string }>("SELECT DISTINCT project FROM file WHERE name LIKE 'baked/%'").toArray()) {
        const index = await this.#files.get(`${project}/baked/index.json`)
        for (const key of Object.values(index ? await index.json<Record<string, string>>() : {})) kept.add(`${project}/baked/${key}.wav`)
        for (const name of JSON.parse(this.#note(`playing/${project}`) ?? '[]') as string[]) kept.add(`${project}/${name}`)
      }
      for (const old of oldest('baked')) {
        if (!full()) break
        if (!kept.has(`${old.project}/${old.name}`)) await drop(old)
      }
    }
    if (full()) throw new Mistake(`the storage is full (${this.#limit / 1e9} GB). Delete instruments that you don't use, old recordings or films first`)
  }

  async write(id: string, name: string, body: Bytes, { from, length, size }: { from: number; length?: number; size?: number }) {
    if (length === undefined) throw new Mistake('the size of the file must be announced')
    const key = `${id}/${name}`, end = from + length, old = this.#file(id, name)
    if (size !== undefined && end > size) throw new Mistake('more arrived than the size that was announced')
    const measured = () => {  // R2 wants to know the length before the content
      const flow = new FixedLengthStream(length)
      body.pipeTo(flow.writable).catch(() => {})  // the reader fails too, and tells
      return flow.readable
    }
    if (from === 0) {
      if (old?.upload) await this.#files.resumeMultipartUpload(key, old.upload).abort().catch(() => {})
      if (old?.upload) this.#sql.exec('DELETE FROM file WHERE project = ? AND name = ?', id, name)
      await this.room((size ?? length) - (old && !old.upload ? old.size : 0))
      if (size === undefined || end === size) {
        await this.#files.put(key, measured())
        this.note(id, name, { size: end, have: end, upload: null, parts: '[]' })
        return { size: end, whole: true }
      }
      const { uploadId } = await this.#files.createMultipartUpload(key)
      this.note(id, name, { size, have: 0, upload: uploadId, parts: '[]' })
    }
    const f = this.#file(id, name)
    if (!f?.upload || f.have !== from || f.size !== size) throw new Mistake('this part does not follow what has arrived')
    if (end < size && length < 5 << 20) throw new Mistake('a part has 5 MB or more, except the last one')
    const upload = this.#files.resumeMultipartUpload(key, f.upload), parts = JSON.parse(f.parts) as R2UploadedPart[]
    const { partNumber, etag } = await upload.uploadPart(parts.length + 1, measured())
    parts.push({ partNumber, etag })
    if (end === size) await upload.complete(parts)
    this.note(id, name, { size, have: end, upload: end === size ? null : f.upload, parts: end === size ? '[]' : JSON.stringify(parts) })
    return { size: end, whole: end === size }
  }

  async read(id: string, name: string, range: (size: number) => { from: number; to: number } | undefined) {
    const f = this.#file(id, name)
    if (!f || f.upload) return 'nothing'
    const part = range(f.size)
    if (!part) return 'outside'
    const found = f.size ? await this.#files.get(`${id}/${name}`, { range: { offset: part.from, length: part.to - part.from + 1 } }) : undefined
    if (found === null) return 'nothing'
    return { size: f.size, ...part, body: (found?.body ?? new Blob([]).stream()) as Bytes }
  }

  async files(id: string, folder: string) {
    return this.#sql.exec<{ name: string; size: number }>('SELECT name, size FROM file WHERE project = ? AND name >= ? AND name < ? AND upload IS NULL', id, `${folder}/`, `${folder}0`).toArray()  // "0" comes right after "/"
      .map(f => ({ name: f.name.slice(folder.length + 1), size: f.size }))
  }
  async remove(id: string, names: string[]) {
    for (const name of names) { this.#sql.exec('DELETE FROM file WHERE project = ? AND name = ?', id, name); this.gone(id, name) }
    for (let i = 0; i < names.length; i += 1000) await this.#files.delete(names.slice(i, i + 1000).map(name => `${id}/${name}`))
  }

  async loadAccess() { return this.#note('access') }
  async saveAccess(text: string) { this.#sql.exec("INSERT OR REPLACE INTO note VALUES ('access', ?)", text) }
}

function tooLarge<T>(job: () => T): T {
  try { return job() } catch (e) { if (/too big|TOOBIG/i.test(String(e))) throw new Mistake('the project, or this edit, is too large for one entry of the database'); throw e }
}
