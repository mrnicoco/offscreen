// Spreads recordings over the keys, by the notes, the loudness and the takes that their names tell: "Cello_A#2_mf_rr1.wav".
import type { Obj } from '../address.ts'
import { type Decode, each, type Facts, facts, type Folder, free, keyName, type Made, slug, soundName, velocities } from './groups.ts'

const steps: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }
const loudness = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff']

export function told(name: string): { key?: number; layer?: number; round?: number } {
  const words = name.replace(/\.[^.]+$/, '').split(/[\s_.()-]+/)
  let key: number | undefined, layer: number | undefined, round: number | undefined
  for (const w of words) {
    const note = /^([a-g])(#|♯|s|b|♭)?(-?\d)$/i.exec(w), take = /^(?:rr|round|take|r)(\d{1,3})$/i.exec(w), hard = /^(?:v|vel|dyn|layer|l)(\d{1,3})$/i.exec(w)
    if (note) { const k = steps[note[1].toLowerCase()] + (/[#♯s]/i.test(note[2] ?? '') ? 1 : note[2] ? -1 : 0) + 12 * (Number(note[3]) + 1); if (k >= 0 && k < 128) key = k }
    else if (take) round = Number(take[1])
    else if (hard) layer = Number(hard[1])
    else if (loudness.includes(w.toLowerCase())) layer = loudness.indexOf(w.toLowerCase())
  }
  if (key === undefined) { const n = words.filter(w => /^\d{2,3}$/.test(w)).map(Number).filter(n => n >= 12 && n < 128); if (n.length === 1) key = n[0] }
  return { ...(key === undefined ? {} : { key }), ...(layer === undefined ? {} : { layer }), ...(round === undefined ? {} : { round }) }
}

type Placed = { name: string; facts: Facts }
// The zones for these recordings. Without notes in the names each one gets a key of its own, from `first` on.
export function spread(list: Placed[], first = 36): Obj[] {
  const all = list.map(x => { const t = told(x.name.split('/').at(-1)!); return { ...x, ...t, key: t.key ?? (x.facts.root === undefined ? undefined : Math.round(x.facts.root)) } })
  const used = new Set<string>()
  const zone = (x: Placed, root: number, more: Obj): Obj => ({ id: free(keyName(Math.round(root)), used), file: x.name, root, ...more, ...(x.facts.loop ? { loop: x.facts.loop } : {}) })
  if (all.length === 1 && all[0].key === undefined) return [zone(all[0], 60, {})]
  if (all.some(x => x.key === undefined)) return all.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })).slice(0, 128 - first).map((x, i) => zone(x, first + i, { keys: [first + i, first + i] }))
  const roots = [...new Set(all.map(x => x.key!))].sort((a, b) => a - b)
  return roots.flatMap((root, i) => {
    const keys = [i ? Math.floor((roots[i - 1] + root) / 2) + 1 : 0, i + 1 < roots.length ? Math.floor((root + roots[i + 1]) / 2) : 127], here = all.filter(x => x.key === root)
    const layers = [...new Set(here.map(x => x.layer ?? 0))].sort((a, b) => a - b)
    return layers.flatMap((layer, n) => {
      const takes = here.filter(x => (x.layer ?? 0) === layer).sort((a, b) => (a.round ?? 0) - (b.round ?? 0) || a.name.localeCompare(b.name)), part = 127 / layers.length
      const span = velocities(n ? Math.round(n * part) + 1 : 0, Math.round((n + 1) * part))
      return takes.map((x, t) => zone(x, x.facts.root !== undefined && Math.round(x.facts.root) === root ? x.facts.root : root, { ...(roots.length > 1 ? { keys } : {}), ...(layers.length > 1 ? { velocities: span } : {}), ...(takes.length > 1 ? { round: t + 1 } : {}) }))
    })
  })
}

// An instrument from single recordings.
export async function wavs(folder: Folder, name: string, decode?: Decode): Promise<Made> {
  const used = new Map<string, string>(), sounds: Made['sounds'] = new Map(), list: Placed[] = [], broken: string[] = []
  await each(folder.names, async file => {
    try {
      let sound = await folder.read(file)
      if (!/\.wav$/i.test(file)) { if (!decode) throw new Error(`${file} is not a WAV file`); sound = await decode(sound, file) }
      const about = await facts(sound, file), called = soundName(file, used)
      sounds.set(called, async () => sound); list.push({ name: called, facts: about })
    } catch (e) { broken.push((e as Error).message) }
  })
  if (!list.length) throw new Error(broken[0] ?? 'there are no recordings')
  const id = slug(name) || 'sound'
  return { source: { type: 'sampler', groups: [{ id, ...(id === name ? {} : { name }), zones: spread(list) }] }, sounds, remarks: broken.slice(0, 5) }
}
