// The instruments and effects that the skills of agent-kit/ offer must be right for the engine, and as loud as the skills say.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { Obj } from '../src/address.ts'
import { Disk } from '../src/disk.ts'
import { Native } from '../src/native.ts'
import { pitchOf } from '../src/notation.ts'
import { Projects } from '../src/projects.ts'

const kit = join(import.meta.dirname, '../../agent-kit/skills')
type Entry = { range?: string; use: string; track: Obj }
const entries = async (file: string) => {
  const text = await readFile(join(kit, file), 'utf8'), all = JSON.parse(text) as Record<string, Entry>
  for (const id of Object.keys(all)) assert.ok(text.split('\n').some(line => line.startsWith(`"${id}": {`) && JSON.parse(`{${line.replace(/,$/, '')}}`)), `${id} is on a line of its own`)
  return Object.entries(all)
}
let folder: string, projects: Projects
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'offscreen-kit-'))
  const disk = new Disk(folder)
  projects = new Projects(disk, new Native(process.env.OFFSCREEN_ENGINE ?? join(import.meta.dirname, '../../build/offscreen'), disk))
})
after(async () => { projects.close(); await rm(folder, { recursive: true }) })

test('each instrument plays at about -20 LUFS', async () => {
  const all = await entries('offscreen-compose/references/instruments.json')
  const tracks = all.map(([id, { range, track }]) => {
    assert.equal(track.id, id)
    const source = track.source as Obj, short = !(Number(source.sustain) > 0.4)
    if (source.type === 'drums') return { ...track, source: { ...source, notes: Array.from({ length: 16 }, (_, i) => ({ start: i / 2, length: 0.4, pitch: [36, 41, 45, 41][i % 4] })) } }
    const [low, high] = range!.split('-').map(p => pitchOf(p)!), pitch = Math.floor((low + high) / 2)
    return { ...track, source: { ...source, notes: short ? Array.from({ length: 30 }, (_, i) => ({ start: i / 4, length: 0.22, pitch })) : [{ start: 0, length: 7.5, pitch }] } }
  })
  const project = await projects.create('instruments', { offscreen: 1, length_seconds: 8, tracks })
  const { found } = await projects.measure(project, all.map(([id]) => id), [{ from: 0, to: 8 }])
  assert.equal(found.length, 15)
  for (const { track, levels: [m] } of found) assert.ok(Math.abs(m.loudest!.loudness + 20) < 0.3 && m.peak! < 0, `${track}: ${JSON.stringify(m)}`)
})

test('each effect peaks at about -6 dB', async () => {
  const all = await entries('offscreen-sound-effects/references/effects.json')
  const project = await projects.create('effects', { offscreen: 1, length_seconds: 6, tracks: all.map(([, e]) => e.track) })
  const { found } = await projects.measure(project, all.map(([id]) => id), [{ from: 0, to: 6 }])
  assert.equal(found.length, 9)
  for (const { track, levels: [m] } of found) assert.ok(Math.abs(m.peak! + 6) < 0.3, `${track}: ${m.peak}`)
})
