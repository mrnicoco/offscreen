// Keeps the projects in a folder. Each one is a folder with the project file, its other files and the history of its edits.
import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, open, readdir, readFile, rename, rm, rmdir, stat, truncate, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { apply, Mistake, type Obj } from './address.ts'
import { lastOf, validId } from './projects.ts'
import type { Bytes, Edit, Store } from './store.ts'

const missing = (e: unknown) => { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e }

async function writeWhole(path: string, content: string, mode = 0o644) {  // a crash leaves the old file or the new one
  const draft = `${path}.${randomUUID()}.new`
  try { await writeFile(draft, content, { mode }); await rename(draft, path) }
  catch (e) { await rm(draft, { force: true }); throw e }
}

export class Disk implements Store {
  readonly root: string
  constructor(root: string) { this.root = resolve(root) }

  folder(id: string): string { return join(this.root, id) }

  async list() {
    const out: { id: string; data: Obj; changed: string }[] = []
    for (const id of (await readdir(this.root).catch(missing)) ?? []) {
      const path = join(this.folder(id), 'project.json'), file = validId.test(id) ? await stat(path).catch(() => undefined) : undefined
      if (file) out.push({ id, data: JSON.parse(await readFile(path, 'utf8')), changed: file.mtime.toISOString() })
    }
    return out
  }

  async open(id: string) {
    const text = await readFile(join(this.folder(id), 'project.json'), 'utf8').catch(missing)
    if (text === undefined) return
    const data = JSON.parse(text) as Obj, path = join(this.folder(id), 'history.jsonl')
    const history = (await readFile(path, 'utf8').catch(missing)) ?? ''
    const whole = history.slice(0, history.lastIndexOf('\n') + 1)
    if (whole !== history) await truncate(path, Buffer.byteLength(whole))  // the end of a line that was cut by a crash
    const edits = whole.split('\n').filter(Boolean).map(line => JSON.parse(line) as Edit)
    const last = lastOf(data)
    for (const e of edits) if (e.n > last) for (const op of e.ops) apply(data, op)  // the history is written first
    if (edits.length) data.history = { last: edits.at(-1)!.n }
    return { data, edits }
  }

  async create(id: string, data: Obj) {
    await mkdir(this.root, { recursive: true })
    try { await mkdir(this.folder(id)) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e }
    await writeWhole(join(this.folder(id), 'project.json'), JSON.stringify(data))
    return true
  }

  async keep(id: string, edit: Edit, data: Obj) {
    await appendFile(join(this.folder(id), 'history.jsonl'), JSON.stringify(edit) + '\n')
    await writeWhole(join(this.folder(id), 'project.json'), JSON.stringify(data))
  }

  async arrived(id: string, name: string) {
    const path = join(this.folder(id), name)
    const file = await stat(path).catch(missing), draft = file ?? (await stat(`${path}.part`).catch(missing))
    return draft?.isFile() ? { size: draft.size, whole: file !== undefined } : undefined
  }

  async write(id: string, name: string, body: Bytes, { from, size }: { from: number; length?: number; size?: number }) {
    const path = join(this.folder(id), name), part = `${path}.part`
    await mkdir(dirname(path), { recursive: true })
    const file = await open(part, from ? 'r+' : 'w')
    try {
      if (from) await file.truncate(from)
      let at = from
      for await (const piece of body) for (let done = 0; done < piece.length;) {
        const { bytesWritten } = await file.write(piece, done, piece.length - done, at)
        done += bytesWritten; at += bytesWritten
      }
      await file.sync()
    } catch (e) { if (size === undefined) await rm(part, { force: true }); throw e } finally { await file.close() }
    const { size: now } = await stat(part), whole = size === undefined || now === size
    if (now > (size ?? now)) { await rm(part, { force: true }); throw new Mistake('more arrived than the size that was announced') }
    if (whole) await rename(part, path)
    return { size: now, whole }
  }

  async read(id: string, name: string, range: (size: number) => { from: number; to: number } | undefined) {
    const path = join(this.folder(id), name), info = await stat(path).catch(missing)
    if (!info?.isFile()) return 'nothing'
    const part = range(info.size)
    if (!part) return 'outside'
    const body = info.size ? Readable.toWeb(createReadStream(path, { start: part.from, end: part.to })) as unknown as Bytes : new Blob([]).stream()
    return { size: info.size, ...part, body }
  }

  async files(id: string, folder: string) {
    const path = join(this.folder(id), folder), names = ((await readdir(path).catch(missing)) ?? []).filter(n => !/\.(part|new)$/.test(n))
    const found = await Promise.all(names.map(async name => ({ name, info: await stat(join(path, name)).catch(missing) })))
    return found.flatMap(({ name, info }) => info?.isFile() ? [{ name, size: info.size }] : [])
  }
  async remove(id: string, names: string[]) {
    for (const name of names) await rm(join(this.folder(id), name), { force: true })
    for (const folder of new Set(names.map(dirname))) await rmdir(join(this.folder(id), folder)).catch(() => {})  // which only takes away an empty one
  }

  loadAccess() { return readFile(join(this.root, '.access.json'), 'utf8').catch(missing) }
  async saveAccess(text: string) { await mkdir(this.root, { recursive: true }); await writeWhole(join(this.root, '.access.json'), text, 0o600) }
}
