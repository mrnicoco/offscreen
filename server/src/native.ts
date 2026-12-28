// Calculates sound with the engine as a program of this computer, on the files that disk.ts keeps.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Obj } from './address.ts'
import type { Disk } from './disk.ts'
import { command, Engine } from './engine.ts'
import { measure } from './loudness.ts'
import type { RenderOptions, Sound } from './store.ts'

export class Native implements Sound {
  readonly program: string
  #disk: Disk
  #checker: Engine
  #catalogue: Promise<Obj> | undefined

  constructor(program: string, disk: Disk) { this.program = resolve(program); this.#disk = disk; this.#checker = new Engine(this.program, 1) }

  async check(id: string, project: Obj) { await this.#checker.ask({ do: 'check', project, folder: this.#disk.folder(id) }) }
  catalogue() { return (this.#catalogue ??= command(this.program, ['catalogue']).then(t => JSON.parse(t) as Obj)) }

  async #inWork<T>(id: string, job: (work: string) => Promise<T>): Promise<T> {
    const work = join(this.#disk.folder(id), `.work-${randomUUID()}`)
    await mkdir(work)
    try { return await job(work) } finally { await rm(work, { recursive: true, force: true }) }
  }

  importMidi(id: string, project: Obj | undefined, name: string, midi: Uint8Array, seconds: number, ownTempo: boolean) {
    return this.#inWork(id, async work => {
      const input = join(work, `${name}.mid`), before = join(work, 'before.json'), after = join(work, 'after.json')
      await writeFile(input, midi)
      if (project) await writeFile(before, JSON.stringify(project))
      const into = project ? ['--into', before, '--at', String(seconds), ...(ownTempo ? ['--own-tempo'] : [])] : []
      const remarks = (await command(this.program, ['import-midi', input, after, ...into])).split('\n').slice(1).join('\n').trim()
      return { project: JSON.parse(await readFile(after, 'utf8')) as Obj, remarks }
    })
  }

  // The engine looks for the files of a project next to its project file, so these two stay out of the work folder.
  async #beside<T>(id: string, project: Obj, job: (path: string) => Promise<T>): Promise<T> {
    const path = join(this.#disk.folder(id), `.work-${randomUUID()}.json`)
    try { await writeFile(path, JSON.stringify(project)); return await job(path) } finally { await rm(path, { force: true }) }
  }

  exportMidi(id: string, project: Obj): Promise<Uint8Array> {
    return this.#beside(id, project, async input => {
      const output = input.replace(/json$/, 'mid')
      try { await command(this.program, ['export-midi', input, output]); return await readFile(output) } finally { await rm(output, { force: true }) }
    })
  }

  render(id: string, project: Obj, name: string, options: RenderOptions) {
    return this.#beside(id, project, async input => {
      const folder = join(this.#disk.folder(id), 'renders'), output = join(folder, `${name}.wav`)
      await mkdir(folder, { recursive: true })
      const args = ['render', input, output]
      if (options.from !== undefined) args.push('--from', String(options.from))
      if (options.to !== undefined) args.push('--to', String(options.to))
      if (options.stems) args.push('--stems', join(folder, name))
      await command(this.program, args)
      return { stems: options.stems ? await readdir(join(folder, name)) : [], measured: await measure(output) }
    })
  }

  close() { this.#checker.close() }
}
