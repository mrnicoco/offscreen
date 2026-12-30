// What an instrument of another program becomes: a sampler of Offscreen, and the recordings that it needs.
import { isObj, type Obj } from '../address.ts'

// A place with files, such as a folder that a person chose or a free library on the web. The names go down with "/".
export type Folder = { names: string[]; read(name: string): Promise<Blob> }
// Turns a sound that is not a WAV file into one. Only a browser can.
export type Decode = (sound: Blob, name: string) => Promise<Blob>
export type Sound = () => Promise<Blob>  // a WAV file

export type Found = { name: string; make(): Promise<Made> }  // one instrument, which is only read once it is wanted
export type Made = {
  source: Obj                 // the sampler. Its files are names in `sounds`
  sounds: Map<string, Sound>
  remarks: string[]           // what was left out
}

// One recording for some keys. Regions with the same settings share a group.
export type Region = { label?: string; folder?: string; group: Obj; zone: Obj & { root: number } }

export const slug = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/#/g, 's').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
// The id of a collection or an instrument in the library.
export const idFor = (name: string, other: string) => slug(name).slice(0, 64) || other
export const round = (x: number, digits = 4) => Number(x.toPrecision(digits))
// A pitch that starts `depth` semitones away, and stays there for the part `sustain`.
export const slide = (depth: number, attack: number, decay: number, sustain: number): { value: number; modulators: Obj[] } => ({
  value: round(depth * sustain), modulators: round(depth * (1 - sustain)) ? [{ id: 'slide', type: 'envelope', every_note: true, attack_s: round(attack, 3), decay_s: round(decay, 3), depth: round(depth * (1 - sustain)) }] : [],
})
const names = ['c', 'cs', 'd', 'ds', 'e', 'f', 'fs', 'g', 'gs', 'a', 'as', 'b']
export const keyName = (key: number) => `${names[((key % 12) + 12) % 12]}${Math.floor(key / 12) - 1}`

// From MIDI's 0 to 127, both included, to 0 to 1.
export const velocities = (low: number, high: number): [number, number] => [low <= 1 ? 0 : round((low - 0.5) / 127), high >= 127 ? 1 : round((high + 0.5) / 127)]

export function free(name: string, used: Set<string>): string {
  let id = name
  for (let n = 2; used.has(id); ++n) id = `${name}-${n}`
  used.add(id)
  return id
}

// These names already mean something inside a sampler, so no group is called after them.
const taken = ['groups', 'notes', 'placements', 'controls', 'midi', 'pitch', 'glide_s', 'legato_fade_s', 'legato_skip_s', 'voicing', 'voices', 'switch', 'seed', 'type']

export function groupsOf(regions: Region[]): Obj[] {
  const gather = (list: Region[], by: (r: Region) => string) => { const out = new Map<string, Region[]>(); for (const r of list) out.set(by(r), [...(out.get(by(r)) ?? []), r]); return [...out.values()] }
  const found = gather(regions, r => JSON.stringify(Object.entries(r.group).filter(([k]) => k !== 'rounds').sort())).flatMap(alike => {
    // Different names are different groups, unless each name is one of the takes that take turns, which only works inside a group.
    const labels = gather(alike, r => r.label ?? ''), turns = labels.some(l => l.some(r => 'round' in r.zone) && new Set(l.map(r => r.zone.round)).size === 1)
    return turns ? [alike] : labels
  })
  const used = new Set(taken)
  return found.map(list => {
    const [first] = list, group: Obj = { ...first.group, ...list.find(r => r.group.rounds)?.group }
    const name = first.label ?? first.folder ?? 'sound', id = free(slug(name) || 'sound', used)
    for (const k of ['level_db', 'pan']) {  // what all zones share is a setting of the group
      const x = first.zone[k]
      if (typeof x !== 'number' || (k === 'level_db' && x > 24) || !list.every(r => r.zone[k] === x)) continue
      group[k] = isObj(group[k]) ? { ...group[k], value: x } : x
      for (const r of list) delete r.zone[k]
    }
    const inside = new Set<string>()
    return { id, ...(slug(name) === name ? {} : { name }), ...group, zones: list.map(({ zone }) => ({ id: free(keyName(Math.round(zone.root)), inside), ...zone })) }
  })
}

// Where a recording is played, and what the file says about it.
export type Facts = { frames: number; rate: number; root?: number; loop?: { from: number; to: number; alternate?: boolean } }

// Reads the parts of a WAV file that tell about its sound, and leaves the sound.
export async function facts(file: Blob, name: string): Promise<Facts> {
  const at = async (from: number, size: number) => new DataView(await file.slice(from, from + size).arrayBuffer())
  const word = (d: DataView, i: number) => String.fromCharCode(d.getUint8(i), d.getUint8(i + 1), d.getUint8(i + 2), d.getUint8(i + 3))
  const head = file.size >= 12 ? await at(0, 12) : undefined
  if (!head || word(head, 0) !== 'RIFF' || word(head, 8) !== 'WAVE') throw new Error(`${name} is not a WAV file`)
  let frame = 0
  const out: Facts = { frames: 0, rate: 0 }
  for (let p = 12; p + 8 <= file.size;) {
    const part = await at(p, 8), size = part.getUint32(4, true), type = word(part, 0)
    if (type === 'fmt ' && size >= 16) { const d = await at(p + 8, 16); out.rate = d.getUint32(4, true); frame = d.getUint16(2, true) * d.getUint16(14, true) / 8 }
    if (type === 'data' && frame) out.frames = Math.floor(Math.min(size, file.size - p - 8) / frame)
    if (type === 'smpl' && size >= 36) {
      const d = await at(p + 8, Math.min(size, 60)), key = d.getUint32(12, true)
      if (key > 0 && key < 128) out.root = key - d.getUint32(16, true) / 2 ** 32
      if (d.getUint32(28, true) > 0 && d.byteLength >= 60) {
        const [from, to] = [d.getUint32(44, true), d.getUint32(48, true) + 1]
        if (to - from > 1) out.loop = { from, to, ...(d.getUint32(40, true) === 1 ? { alternate: true } : {}) }
      }
    }
    p += 8 + size + (size & 1)
  }
  if (!out.frames) throw new Error(`${name} holds no sound`)
  if (out.loop && out.loop.to > out.frames) delete out.loop
  return out
}

// Does `job` for all of them, a few at the same time.
export async function each<T>(list: Iterable<T>, job: (x: T) => Promise<void>, together = 6) {
  const left = [...list].values()
  await Promise.all(Array.from({ length: together }, async () => { for (const x of left) await job(x) }))
}

// The name of a recording in the library: its place in the folder as one word, short enough for a file.
export function soundName(path: string, used: Map<string, string>): string {
  const parts = path.replace(/\.[^./]+$/, '').split('/').map(slug).filter(Boolean)
  while (parts.length > 1 && parts.join('-').length > 90) parts.shift()
  const base = parts.join('-').slice(-90).replace(/^-/, '') || 'sound'
  let name = `${base}.wav`
  for (let n = 2; used.has(name) && used.get(name) !== path; ++n) name = `${base}-${n}.wav`
  used.set(name, path)
  return name
}
