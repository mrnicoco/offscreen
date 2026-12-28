// The operations behind every gesture on clips and patterns. Seconds are seconds of the film.
import type { Tempo } from '../core/time.ts'
import type { Clip, Layer, Obj, Op, Pattern, Placement, Project } from '../core/types.ts'
import { layerAt, type Part, placementsOf } from './rows.ts'

const round = (x: number) => Number(x.toFixed(5))
const last = (at: string) => at.slice(at.lastIndexOf('/') + 1)
export const shortest = 0.02
// Leaves out what a clip only holds when it is needed.
const without = (p: Part, key: string): Op[] => (p.item && key in p.item ? [{ op: 'unset', at: `${p.at}/${key}` }] : [])

export function free(taken: Iterable<string>, base: string): string {
  const used = new Set(taken), stem = base.replace(/-\d+$/, '')
  if (!used.has(base)) return base
  let n = 2
  while (used.has(`${stem}-${n}`)) ++n
  return `${stem}-${n}`
}

// A layer that simply plays from its start gets a first clip when something is done that only a clip can hold.
export function asClip(part: Part, project: Project): { part: Part; ops: Op[] } {
  if (part.kind !== 'sound') return { part, ops: [] }
  const layer = layerAt(project, part.track)!, clip: Clip = { id: 'first', start: 0 }
  return { ops: [{ op: 'set', at: `${part.track}/clips`, value: [clip as unknown as Obj] }], part: { ...part, kind: 'clip', at: `${part.track}/clips/first`, item: clip, name: part.name || layer.id } }
}

// The second of the film where the starts of the clips of this part count from.
const base = (p: Part) => p.start - ((p.item as Clip | undefined)?.start ?? 0)
const beat = (p: Part, tempo: Tempo, seconds: number) => {
  // Beats count from the layer, whose own start is where this placement would have beat 0.
  const now = (p.item as Placement).beat ?? 0
  return round(Math.max(0, now + tempo.beats(seconds) - tempo.beats(p.start)))
}
const beatsBetween = (tempo: Tempo, a: number, b: number) => round(tempo.beats(b) - tempo.beats(a))
const lengthOf = (p: Part) => (p.item as Placement).beats ?? p.pattern!.beats
const wrap = (x: number, by: number) => round(((x % by) + by) % by)

export function moveTo(p: Part, start: number, tempo: Tempo): Op {
  if (p.kind === 'placement') return { op: 'set', at: `${p.at}/beat`, value: beat(p, tempo, start) }
  if (p.kind === 'clip') return { op: 'set', at: `${p.at}/start`, value: round(Math.max(0, start) - base(p)) }
  return { op: 'set', at: `${p.at}/start`, value: 0 }  // see moveSound
}
// Moves a layer that has no clips. `start` counts from what holds it, so this adds to it.
export const moveSound = (p: Part, layer: Layer, by: number): Op => ({ op: 'set', at: `${p.track}/start`, value: round((layer.start ?? 0) + by) })

export function trimStart(p: Part, start: number, tempo: Tempo): Op[] {
  const to = Math.min(start, p.end - shortest)
  if (p.kind === 'placement') {
    const item = p.item as Placement, at = beat(p, tempo, to), by = at - (item.beat ?? 0)
    if (by >= lengthOf(p)) return []
    return [{ op: 'set', at: `${p.at}/beat`, value: at }, { op: 'set', at: `${p.at}/beats`, value: round(lengthOf(p) - by) }, ...offset(p, wrap((item.offset ?? 0) + by, p.pattern!.beats))]
  }
  const from = Math.max(to, p.zero, 0), ops: Op[] = [{ op: 'set', at: `${p.at}/start`, value: round(from - base(p)) }, ...offset(p, round(from - p.zero))]
  if (!p.open) ops.push({ op: 'set', at: `${p.at}/length`, value: round(p.end - from) })
  return ops
}
const offset = (p: Part, value: number): Op[] => (value > 0 ? [{ op: 'set', at: `${p.at}/offset`, value }] : without(p, 'offset'))

// `sounds` is when the sound itself is over. A clip that is pulled to there has no length of its own any more.
export function trimEnd(p: Part, end: number, tempo: Tempo, sounds = Infinity): Op[] {
  const to = Math.max(end, p.start + shortest)
  if (p.kind === 'placement') return [{ op: 'set', at: `${p.at}/beats`, value: Math.max(1 / 16, beatsBetween(tempo, p.start, to)) }]
  if (to >= sounds - 0.005 && !p.fadeOut) return without(p, 'length')
  return [{ op: 'set', at: `${p.at}/length`, value: round(Math.min(to, Math.max(sounds, p.start + shortest)) - p.start) }]
}

export function fade(p: Part, side: 'in' | 'out', seconds: number): Op[] {
  const long = p.end - p.start, value = round(Math.min(Math.max(0, seconds), long - (side === 'in' ? p.fadeOut : p.fadeIn))), at = `${p.at}/fade_${side}_s`
  const ops: Op[] = value > 0.001 ? [{ op: 'set', at, value }] : without(p, `fade_${side}_s`)
  if (side === 'out' && p.kind === 'clip' && p.open && value > 0.001) ops.unshift({ op: 'set', at: `${p.at}/length`, value: round(long) })
  return ops
}
export function gain(p: Part, db: number): Op[] {
  const value = Number(Math.min(24, Math.max(-60, db)).toFixed(1))
  return value ? [{ op: 'set', at: `${p.at}/gain_db`, value }] : without(p, 'gain_db')
}
export const mute = (p: Part, on: boolean): Op[] => (on ? [{ op: 'set', at: `${p.at}/mute`, value: true }] : without(p, 'mute'))
export const remove = (p: Part): Op => ({ op: 'remove', at: p.at })

const listOf = (p: Part) => p.at.slice(0, p.at.lastIndexOf('/'))
const idsOn = (layer: Layer | undefined) => [...(layer?.clips ?? []), ...(layer ? placementsOf(layer) : [])].map(x => x.id)

// Copies parts so that each begins at its place in `starts`. New ids stay free of each other. `to` is another track, for patterns.
export function copyTo(project: Project, tempo: Tempo, parts: { part: Part; start: number; to?: string }[]): { ops: Op[]; items: string[] } {
  const taken = new Map<string, string[]>(), ops: Op[] = [], items: string[] = []
  for (const { part, start, to } of parts) {
    const list = to ? `${to}/source/placements` : listOf(part), track = to ?? part.track
    if (!taken.has(list)) taken.set(list, idsOn(layerAt(project, track)))
    const id = free(taken.get(list)!, last(part.at)), item = structuredClone(part.item) as unknown as Obj
    taken.get(list)!.push(id)
    if (part.kind === 'placement') item.beat = beat(part, tempo, start); else item.start = round(Math.max(0, start) - base(part))
    if (to) delete item.layers  // the pads of another track have other names
    ops.push({ op: 'add', to: list, item: { ...item, id } })
    items.push(`${list}/${id}`)
  }
  return { ops, items }
}

// Moves a pattern to another track.
export function toTrack(project: Project, tempo: Tempo, part: Part, start: number, to: string): { ops: Op[]; item: string } {
  const { ops, items } = copyTo(project, tempo, [{ part, start, to }])
  return { ops: [{ op: 'remove', at: part.at }, ...ops], item: items[0]! }
}

export function cut(project: Project, tempo: Tempo, p: Part, at: number): { ops: Op[]; item: string } | undefined {
  if (at <= p.start + shortest || at >= p.end - shortest) return undefined
  const id = free(idsOn(layerAt(project, p.track)).concat('first'), last(p.at)), item = { ...structuredClone(p.item), id } as unknown as Obj
  const ops: Op[] = []
  if (p.kind === 'placement') {
    const first = beatsBetween(tempo, p.start, at), whole = p.item as Placement
    ops.push({ op: 'set', at: `${p.at}/beats`, value: first })
    Object.assign(item, { beat: round((whole.beat ?? 0) + first), beats: round(lengthOf(p) - first), offset: wrap((whole.offset ?? 0) + first, p.pattern!.beats) })
    if (!item.offset) delete item.offset
  } else {
    ops.push({ op: 'set', at: `${p.at}/length`, value: round(at - p.start) })
    Object.assign(item, { start: round(at - base(p)), offset: round(at - p.zero) })
    if (!p.open) item.length = round(p.end - at)
  }
  if (p.fadeOut) ops.push({ op: 'unset', at: `${p.at}/fade_out_s` })
  delete item.fade_in_s
  ops.push({ op: 'add', to: listOf(p), item })
  return { ops, item: `${listOf(p)}/${id}` }
}

// ----- New things -----

export function addClip(layer: Layer, track: string, start: number, zero: number): { ops: Op[]; item: string } {
  const id = free([...idsOn(layer), ...(layer.clips ? [] : ['first'])], 'clip'), clip: Obj = { id, start: round(Math.max(0, start - zero)) }
  // The place where the layer played until now stays, as its first clip.
  if (!layer.clips) return { ops: [{ op: 'set', at: `${track}/clips`, value: [{ id: 'first', start: 0 }, clip] }], item: `${track}/clips/${id}` }
  return { ops: [{ op: 'add', to: `${track}/clips`, item: clip }], item: `${track}/clips/${id}` }
}
export function addPlacement(layer: Layer, track: string, pattern: Pattern, start: number, zero: number, tempo: Tempo): { ops: Op[]; item: string } {
  const id = free(idsOn(layer), pattern.id)
  return {
    ops: [{ op: 'add', to: `${track}/source/placements`, item: { id, pattern: pattern.id, beat: round(Math.max(0, tempo.beats(start) - tempo.beats(zero))), beats: pattern.beats } }],
    item: `${track}/source/placements/${id}`,
  }
}
