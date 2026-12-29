// Writes the operations for the server (see server/src/address.ts) behind each action of the sound editor and the mixer.
import { layers, resolve, type Found, type LayerRow } from './address.ts'
import { baseOf, type Point } from './evaluate.ts'
import { idOf, isObj, join, objects, type Catalogue, type Json, type Obj, type Op, type Spec } from './types.ts'

const parent = (at: string) => at.slice(0, Math.max(0, at.lastIndexOf('/')))
const last = (at: string) => at.slice(at.lastIndexOf('/') + 1)

export function slug(name: string): string {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}
export function fresh(used: Iterable<string>, name: string): string {
  const taken = new Set(used), base = slug(name) || 'item'
  let id = base
  for (let n = 2; taken.has(id); ++n) id = `${base}-${n}`
  return id
}

// Everything inside a layer shares one set of names in an address, so a new id must be free among all of them.
function namesIn(layer: Obj, catalogue: Catalogue): string[] {
  return ['source', ...Object.keys(catalogue.layer), ...Object.keys(catalogue.place ?? {}), ...['children', 'inserts', 'sends'].flatMap(k => objects(layer[k]).map(idOf))]
}
const layerAt = (project: Obj, catalogue: Catalogue, at: string): Obj => {
  if (!at) return { children: project.tracks ?? [] }
  const found = resolve(project, catalogue, at)
  return found?.kind === 'layer' && isObj(found.value) ? found.value : {}
}

// ---- What moves a setting

export type Movement = 'lfo' | 'random' | 'envelope' | 'follow' | 'signal' | OfNote
export type OfNote = 'velocity' | 'key' | 'chance' | 'control'
export const movements: { type: Movement; name: string }[] = [
  { type: 'lfo', name: 'LFO' }, { type: 'envelope', name: 'Envelope' }, { type: 'random', name: 'Random' }, { type: 'follow', name: 'A sound' }, { type: 'signal', name: 'The film' },
]
// What makes one note of a sampler different from the next.
export const ofNotes: { type: OfNote; name: string; said: string }[] = [
  { type: 'velocity', name: 'Velocity', said: 'the velocity' }, { type: 'key', name: 'Key', said: 'the key' }, { type: 'chance', name: 'Chance', said: 'chance' }, { type: 'control', name: 'A wheel', said: 'the modulation wheel' },
]

// A first depth that is clearly heard and not extreme, in the unit of the setting.
export function firstDepth(spec: Spec, base: number): number {
  if (spec.round) return 45
  const span = spec.high - spec.low
  const by = spec.unit === 'dB' ? 6 : spec.unit === 'semitones' ? 1 : spec.unit === 'cents' ? 10 : spec.unit === 'octaves' ? 1
    : ['Hz', 's', 'ms', 'x', ':1'].includes(spec.unit) ? Math.abs(base) / 2 || span / 100 : span / 4
  return Number(Math.min(by, span / 4).toPrecision(2))
}

export function addMovement(found: Found, type: Movement, options: { depth?: number; track?: string; signal?: string } = {}): { ops: Op[]; at: string } {
  const value = isObj(found.value) ? found.value : {}, list = objects(value.modulators)
  const depth = options.depth ?? firstDepth(found.spec!, baseOf(found.value, found.spec!))
  const id = fresh([...list.map(idOf), 'value', 'curve', 'modulators'], type === 'follow' ? 'follower' : type === 'signal' ? options.signal || 'film' : type)
  const item: Obj = type === 'lfo' ? { id, type: 'lfo', shape: 'sine', rate_hz: 1, depth }
    : type === 'random' ? { id, type: 'lfo', shape: 'drift', seed: list.length + 1, rate_hz: 2, depth }
    : type === 'envelope' ? { id, type: 'envelope', attack_s: 0.05, decay_s: 1, depth, ...(found.trail.some(s => s.kind === 'group') ? { every_note: true } : {}) }
    : type === 'velocity' || type === 'key' ? { id, type, depth }
    : type === 'chance' ? { id, type: 'random', depth }
    : type === 'control' ? { id, type, control: 'cc1', depth }
    : type === 'signal' ? { id, type: 'signal', signal: options.signal ?? '', depth }
    : { id, type: 'follow', track: options.track ?? '', depth: -depth }
  return { ops: [{ op: 'add', to: `${found.at}/modulators`, item }], at: join(found.at, id) }
}

// Counts the turns of an LFO in seconds, beats or frames. The speed stays close to what it was.
export function setSpeed(at: string, m: Obj, unit: 'seconds' | 'beats' | 'frames', count: number): Op[] {
  const left = ['rate_hz', 'every_beats', 'every_frames'].filter(name => m[name] !== undefined).map((name): Op => ({ op: 'unset', at: `${at}/${name}` }))
  return [...left, { op: 'set', at: `${at}/${unit === 'seconds' ? 'rate_hz' : `every_${unit}`}`, value: count }]
}

export const setCurve = (at: string, curve: Point[]): Op => (curve.length ? { op: 'set', at: `${at}/curve`, value: curve as Json } : { op: 'unset', at: `${at}/curve` })

// ---- Effects

export function addEffect(project: Obj, catalogue: Catalogue, layer: string, type: string, before?: string): { ops: Op[]; at: string } {
  const target = layerAt(project, catalogue, layer), id = fresh(namesIn(target, catalogue), type)
  const item: Obj = { id, type }
  if (type === 'equaliser') item.bands = [
    { id: 'low', shape: 'low_shelf', hz: 100 }, { id: 'body', hz: 400 }, { id: 'presence', hz: 2500 }, { id: 'high', shape: 'high_shelf', hz: 8000 },
  ]
  // A limiter protects what comes after everything else, so new effects go before it.
  const inserts = objects(target.inserts), end = inserts.at(-1)
  if (before === undefined && type !== 'limiter' && end?.type === 'limiter') before = idOf(end)
  return { ops: [{ op: 'add', to: `${layer}/inserts`, item, ...(before === undefined ? {} : { before }) }], at: join(layer, id) }
}

export function moveEffect(project: Obj, catalogue: Catalogue, at: string, layer: string, before?: string, copy = false): Op[] {
  const from = parent(at), id = last(at)
  if (id === before && from === layer) return []
  const place = before === undefined ? {} : { before }
  if (!copy && from === layer) return [{ op: 'move', at, to: `${layer}/inserts`, ...place }]
  const item = structuredClone(resolve(project, catalogue, at)!.value as Obj)
  item.id = fresh(namesIn(layerAt(project, catalogue, layer), catalogue), id)
  return [...(copy ? [] : [{ op: 'remove', at } as Op]), { op: 'add', to: `${layer}/inserts`, item, ...place }]
}

export function addBand(found: Found, hz: number, gain: number): { ops: Op[]; at: string } {
  const id = fresh([...objects((found.value as Obj).bands).map(idOf), 'mix'], 'band')
  return { ops: [{ op: 'add', to: `${found.at}/bands`, item: { id, hz: Number(hz.toPrecision(4)), gain_db: Number(gain.toFixed(1)) } }], at: join(found.at, id) }
}

// ---- Sends

export function addSend(project: Obj, catalogue: Catalogue, at: string, to: string): Op[] {
  const id = fresh(namesIn(layerAt(project, catalogue, at), catalogue), `to-${last(to)}`)  // an id can't hold the "/" of a nested address
  return [{ op: 'add', to: `${at}/sends`, item: { id, to, level_db: -12 } }]
}
// The layers whose sound a layer listens to, through followers at any depth and through the side chains of its compressors.
export function listensTo(layer: Obj): string[] {
  const out: string[] = []
  const walk = (x: Json | undefined) => {
    if (Array.isArray(x)) return x.forEach(walk)
    if (!isObj(x)) return
    if (x.type === 'follow' && typeof x.track === 'string') out.push(x.track)
    if (typeof x.listen_to === 'string') out.push(x.listen_to)
    for (const [key, value] of Object.entries(x)) if (key !== 'children' && key !== 'notes' && key !== 'curve') walk(value)
  }
  walk(layer)
  return out
}
// Where the sound of a layer arrives: in what holds it, where it sends to, and in the layers that listen to it. The engine refuses circles.
function arrivals(project: Obj, from: string): Set<string> {
  const all = layers(project), out = new Map<string, string[]>(all.map(r => [r.at, r.at.includes('/') ? [parent(r.at)] : []]))
  for (const r of all) {
    for (const s of objects(r.layer.sends)) out.get(r.at)!.push(String(s.to))
    for (const heard of listensTo(r.layer)) out.get(heard)?.push(r.at)
  }
  const seen = new Set([from]), todo = [from]
  while (todo.length) for (const next of out.get(todo.pop()!) ?? []) if (!seen.has(next)) seen.add(next), todo.push(next)
  return seen
}
const inSeveralClips = (project: Obj, at: string) => layers(project).some(r => at.startsWith(`${r.at}/`) && objects(r.layer.clips).length > 1)

export function sendTargets(project: Obj, at: string): LayerRow[] {
  const all = layers(project), already = new Set(objects(all.find(r => r.at === at)?.layer.sends).map(s => String(s.to)))
  return all.filter(r => (r.layer.kind === 'bus' || !r.at.includes('/')) && !already.has(r.at) && !at.startsWith(`${r.at}/`) && !arrivals(project, r.at).has(at))
}
export function listenTargets(project: Obj, at: string): LayerRow[] {
  const after = arrivals(project, at)
  return layers(project).filter(r => !after.has(r.at) && !inSeveralClips(project, r.at))
}

// ---- Layers

export const newSources: { type: string; name: string; source: Obj }[] = [
  { type: 'tone', name: 'Tone', source: { type: 'tone', hz: 110, decay_s: 1 } },
  { type: 'noise', name: 'Noise', source: { type: 'noise', decay_s: 0.5 } },
  { type: 'synth', name: 'Synth', source: { type: 'synth', cutoff_hz: 3000 } },
]
// These play notes, so one of them can take the place of another and keep what it plays.
export const takesNotes = (source: Json | undefined): boolean => isObj(source) && ['synth', 'sampler', 'plugin'].includes(String(source.type))
export const notesOf = (source: Obj): Obj => Object.fromEntries(['notes', 'placements', 'controls'].filter(k => source[k] !== undefined).map(k => [k, source[k]!]))

export function addLayer(project: Obj, catalogue: Catalogue, into: string, name: string, content: Obj): { ops: Op[]; at: string } {
  const id = fresh(into ? namesIn(layerAt(project, catalogue, into), catalogue) : ['master', ...objects(project.tracks).map(idOf)], name)
  const ops: Op[] = [{ op: 'add', to: into ? `${into}/children` : 'tracks', item: { id, name, ...content } }]
  return { ops, at: join(into, id) }
}

export function duplicateLayer(project: Obj, catalogue: Catalogue, at: string): { ops: Op[]; at: string } {
  const layer = structuredClone(resolve(project, catalogue, at)!.value as Obj), into = parent(at), name = String(layer.name ?? layer.id)
  const siblings = objects(into ? layerAt(project, catalogue, into).children : project.tracks)
  const next = siblings[siblings.findIndex(l => idOf(l) === last(at)) + 1]
  const id = fresh(into ? namesIn(layerAt(project, catalogue, into), catalogue) : ['master', ...siblings.map(idOf)], name)
  const number = /-(\d+)$/.exec(id)?.[1] ?? '2'
  const item = { ...layer, id, name: `${name.replace(/ \d+$/, '')} ${number}` }
  return { ops: [{ op: 'add', to: into ? `${into}/children` : 'tracks', item, ...(next ? { before: idOf(next) } : {}) }], at: join(into, id) }
}

// Removes a layer with everything that names it elsewhere, which the engine would refuse otherwise.
export function removeLayer(project: Obj, catalogue: Catalogue, at: string): Op[] {
  const gone = (name: Json | undefined) => typeof name === 'string' && (name === at || name.startsWith(`${at}/`))
  const ops: Op[] = []
  const setting = (value: Json, where: string) => {
    if (!isObj(value)) return
    for (const m of objects(value.modulators)) {
      if (m.type === 'follow' && gone(m.track)) ops.push({ op: 'remove', at: join(where, idOf(m)) })
      else part(m, join(where, idOf(m)))
    }
  }
  const part = (o: Obj, where: string) => { for (const [k, v] of Object.entries(o)) setting(v, `${where}/${k}`) }
  const layer = (l: Obj, where: string) => {
    if (gone(where)) return
    part(l, where)
    if (isObj(l.source)) { part(l.source, `${where}/source`); for (const o of [...objects(l.source.oscillators), ...objects(l.source.groups)]) part(o, `${where}/source/${idOf(o)}`) }
    for (const i of objects(l.inserts)) {
      if (gone(i.listen_to)) ops.push({ op: 'unset', at: `${where}/${idOf(i)}/listen_to` })
      part(i, `${where}/${idOf(i)}`)
      for (const b of objects(i.bands)) part(b, `${where}/${idOf(i)}/${idOf(b)}`)
    }
    for (const s of objects(l.sends)) {
      if (gone(s.to)) ops.push({ op: 'remove', at: `${where}/${idOf(s)}` })
      else part(s, `${where}/${idOf(s)}`)
    }
  }
  for (const r of layers(project)) layer(r.layer, r.at)
  if (isObj(project.master)) layer(project.master, 'master')
  const into = parent(at)
  if (into) {  // clips and placements can name the layers that they play
    const holder = layerAt(project, catalogue, into), id = last(at)
    const lists: [string, Obj[]][] = [[`${into}/clips`, objects(holder.clips)], [`${into}/source/placements`, isObj(holder.source) ? objects(holder.source.placements) : []]]
    for (const [where, list] of lists) for (const c of list)
      if (Array.isArray(c.layers) && c.layers.includes(id)) ops.push({ op: 'set', at: `${where}/${idOf(c)}/layers`, value: c.layers.filter(x => x !== id) })
  }
  return [...ops, { op: 'remove', at }]
}

// Mute, solo, bypass and other switches that the project leaves out when they are off.
export const flip = (at: string, name: string, on: boolean): Op => (on ? { op: 'set', at: join(at, name), value: true } : { op: 'unset', at: join(at, name) })
