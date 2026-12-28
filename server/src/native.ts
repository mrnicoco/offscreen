// Calculates sound with the engine as a program of this computer, on the files that disk.ts keeps.
import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Obj, Op } from './address.ts'
import type { Disk } from './disk.ts'
import { command, Engine } from './engine.ts'
import { jobAt, wavHead } from './files.ts'
import { Ear, type Note } from './hearing.ts'
import { type Measure, Meter, Sections } from './loudness.ts'
import type { Bake, MidiPart, RenderOptions, Sound } from './store.ts'

export class Native implements Sound {
  readonly program: string
  #disk: Disk
  #checker: Engine
  #striker: Engine
  #catalogue: Promise<Obj> | undefined

  constructor(program: string, disk: Disk) { this.program = resolve(program); this.#disk = disk; this.#checker = new Engine(this.program, 1); this.#striker = new Engine(this.program, 1) }

  async check(id: string, project: Obj) { return ((await this.#checker.ask({ do: 'check', project, folder: this.#disk.folder(id) })).reply.bakes ?? []) as Bake[] }
  async job(id: string, project: Obj, path: string) {
    const { reply } = await this.#checker.ask({ do: 'check', jobs: true, project, folder: this.#disk.folder(id) })
    return jobAt(reply.bakes as Bake[] | undefined, path)
  }
  catalogue() { return (this.#catalogue ??= command(this.program, ['catalogue']).then(t => JSON.parse(t) as Obj)) }

  async importMidi(id: string, project: Obj, name: string, midi: Uint8Array, { seconds, ownTempo, track }: { seconds: number; ownTempo: boolean; track?: string }) {
    const { reply } = await this.#checker.ask({ do: 'import-midi', project, folder: this.#disk.folder(id), name, seconds, own_tempo: ownTempo, ...(track ? { track } : {}) }, midi)
    return { ops: reply.ops as unknown as Op[], remarks: ((reply.remarks ?? []) as string[]).join('\n') }
  }

  // The engine looks for the files of a project next to its project file.
  async #beside<T>(id: string, project: Obj, job: (path: string) => Promise<T>): Promise<T> {
    const path = join(this.#disk.folder(id), `.work-${randomUUID()}.json`)
    try { await writeFile(path, JSON.stringify(project)); return await job(path) } finally { await rm(path, { force: true }) }
  }

  async exportMidi(id: string, project: Obj, part: MidiPart = {}): Promise<Uint8Array> {
    return (await this.#checker.ask({ do: 'export-midi', project, folder: this.#disk.folder(id), ...part })).data
  }

  async strike(id: string, project: Obj, what: { at: string; pitch?: number; velocity: number; seconds: number }): Promise<Uint8Array> {
    const { data } = await this.#striker.ask({ do: 'sound', project, folder: this.#disk.folder(id), ...what })
    return Buffer.concat([wavHead(data.length / 8, true), data])
  }
  async waveform(id: string, project: Obj, at: string) {
    return (await this.#striker.ask({ do: 'waveform', project, folder: this.#disk.folder(id), at })).reply as { rate: number; peaks: number[] }
  }

  render(id: string, project: Obj, name: string, options: RenderOptions) {
    return this.#beside(id, project, async input => {
      const folder = join(this.#disk.folder(id), 'renders'), output = join(folder, `${name}.wav`)
      await mkdir(folder, { recursive: true })
      const args = ['render', input, output]
      if (options.from !== undefined) args.push('--from', String(options.from))
      if (options.to !== undefined) args.push('--to', String(options.to))
      if (options.track) args.push('--track', options.track)
      if (options.headphones) args.push('--headphones')
      if (options.stems) args.push('--stems', join(folder, name))
      await command(this.program, args)
      const from = Math.round((options.from ?? 0) * 3000) / 3000, samples = Math.round(((options.to ?? Number(project.length_seconds)) - from) * 48000)
      const ear = options.listen && new Ear(options.listen, from, samples, (await this.#checker.ask({ do: 'notes', project, folder: this.#disk.folder(id), alone: options.track ?? '' })).reply.notes as Note[])
      const sections = options.sections && new Sections(options.sections.map(s => ({ from: s.from - from, to: s.to - from })))
      const measured = await measure(output, ear || sections ? { add: (l, r) => { ear?.add(l, r); sections?.add(l, r) } } : undefined)
      if (sections) await rm(output)
      return { stems: options.stems ? await readdir(join(folder, name)) : [], measured, ...(ear ? { heard: ear.result() } : {}), ...(sections ? { sections: sections.result() } : {}) }
    })
  }

  close() { this.#checker.close(); this.#striker.close() }
}

// 24-bit stereo, as `offscreen render` writes it. `also` hears every sample, too.
async function measure(path: string, also?: { add(l: number, r: number): void }): Promise<Measure> {
  const file = await open(path)
  try {
    const head = Buffer.alloc(4096)
    await file.read(head, 0, head.length, 0)
    let at = 12
    while (head.toString('latin1', at, at + 4) !== 'data') { at += 8 + head.readUInt32LE(at + 4); if (at > 4000) throw new Error(`${path} holds no sound`) }
    const meter = new Meter()
    let left = head.readUInt32LE(at + 4), place = at + 8
    const part = Buffer.alloc(6 * 48000)
    while (left >= 6) {
      const { bytesRead } = await file.read(part, 0, Math.min(part.length, left), place)
      if (bytesRead < 6) break
      const whole = bytesRead - bytesRead % 6
      for (let i = 0; i < whole; i += 6) { const l = part.readIntLE(i, 3) / 8388608, r = part.readIntLE(i + 3, 3) / 8388608; meter.add(l, r); also?.add(l, r) }
      left -= whole; place += whole
    }
    return meter.result()
  } finally { await file.close() }
}
