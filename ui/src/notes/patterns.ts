// The library: patterns belong to the project, and tracks place them. Editing a pattern changes every placement.
import { type Control, nameOf, type Layer, type Note, type Obj, type Op, type Pattern, type Placement, type Project } from '../core/types.ts'
import type { Tempo } from '../core/time.ts'
import { beatOf, beatsOf, tidy } from './notes.ts'

export type Change = { label: string; ops: Op[] }
/** Where a placement is: "strings" and "verse" for strings/source/placements/verse. */
export type Use = { track: string; layer: Layer; placement: Placement }

export const isDrums = (l: Layer) => l.source?.type === 'drums'
export const playsNotes = (l: Layer) => l.source?.type === 'drums' || l.source?.type === 'synth' || l.source?.type === 'sampler' || (l.source?.type === 'plugin' && !l.source.file)
export const patternAt = (p: Project, id: string) => p.patterns?.find(x => x.id === id)

/** Every layer that can hold patterns, at any depth. */
export function* players(layers: Layer[] = [], outside = ''): Generator<{ track: string; layer: Layer }> {
  for (const layer of layers) {
    const track = outside + layer.id
    if (playsNotes(layer)) yield { track, layer }
    yield* players(layer.children, `${track}/`)
  }
}

export function uses(project: Project, pattern: string): Use[] {
  const out: Use[] = []
  for (const { track, layer } of players(project.tracks))
    for (const placement of layer.source?.placements ?? []) if (placement.pattern === pattern) out.push({ track, layer, placement })
  return out
}

/** Whether a pattern is for drums. One that nothing uses yet fits both, unless it was made for one of them. */
export function kindOf(project: Project, pattern: string): 'drums' | 'notes' | 'any' {
  const kinds = new Set(uses(project, pattern).map(u => isDrums(u.layer)))
  return kinds.size !== 1 ? 'any' : kinds.has(true) ? 'drums' : 'notes'
}

export const lengthOf = (p: Placement, pattern: Pattern) => p.beats ?? pattern.beats

/** Where in its pattern a placement is at this beat of its track, or undefined outside of it. */
export function insidePattern(beat: number, p: Placement, pattern: Pattern): number | undefined {
  const into = beat - (p.beat ?? 0)
  return into < 0 || into >= lengthOf(p, pattern) ? undefined : (into + (p.offset ?? 0)) % pattern.beats
}

/** The beat of the track where a place in the pattern is next heard in this placement, or undefined if a cut hides it. */
export function onTrack(inside: number, p: Placement, pattern: Pattern): number | undefined {
  const into = (((inside - (p.offset ?? 0)) % pattern.beats) + pattern.beats) % pattern.beats
  return into < lengthOf(p, pattern) ? tidy((p.beat ?? 0) + into) : undefined
}

function free(taken: Iterable<string>, base: string): string {
  const used = new Set(taken)
  if (!used.has(base)) return base
  let n = 2
  while (used.has(`${base}-${n}`)) ++n
  return `${base}-${n}`
}
const slug = (name: string) => name.normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'pattern'
const freePattern = (project: Project, name: string) => free((project.patterns ?? []).map(p => p.id), slug(name))
const freePlacement = (layer: Layer, base: string) => free((layer.source?.placements ?? []).map(p => p.id), base)
function freeName(project: Project, name: string): string {
  const used = new Set((project.patterns ?? []).map(nameOf)), stem = name.replace(/ \d+$/, '')
  if (!used.has(name)) return name
  let n = 2
  while (used.has(`${stem} ${n}`)) ++n
  return `${stem} ${n}`
}

const listOf = (track: string) => `${track}/source/placements`

export const writeNotes = (pattern: Pattern, notes: Note[], label: string): Change => ({ label: `${label} in ${nameOf(pattern)}`, ops: [{ op: 'set', at: `patterns/${pattern.id}/notes`, value: notes as Obj[] }] })

/** The same with the pedal and other controls, for a recording. */
export function writeTake(pattern: Pattern, notes: Note[], controls: Control[] | undefined, label: string): Change {
  const change = writeNotes(pattern, notes, label)
  return controls ? { ...change, ops: [...change.ops, { op: 'set', at: `patterns/${pattern.id}/controls`, value: controls as unknown as Obj[] }] } : change
}

export function place(pattern: Pattern, track: string, layer: Layer, beat: number): Change & { placement: string } {
  const placement = freePlacement(layer, pattern.id)
  return { label: `Placed ${nameOf(pattern)} on ${nameOf(layer)}`, placement, ops: [{ op: 'add', to: listOf(track), item: { id: placement, pattern: pattern.id, beat: tidy(beat), beats: pattern.beats } }] }
}

export function create(project: Project, name: string, beats: number, on?: { track: string; layer: Layer; beat: number }, notes: Note[] = []): Change & { pattern: string; placement?: string } {
  const called = freeName(project, name), id = freePattern(project, called), pattern: Pattern = { id, name: called, beats, notes }
  const placed = on && place(pattern, on.track, on.layer, on.beat)
  return { label: `Added ${called}`, pattern: id, placement: placed?.placement, ops: [{ op: 'add', to: 'patterns', item: pattern as Obj }, ...(placed?.ops ?? [])] }
}

/** Gives one placement a pattern of its own, so that editing it leaves the others alone. */
export function makeOwn(project: Project, use: Use): Change & { pattern: string } {
  const old = patternAt(project, use.placement.pattern)!, name = freeName(project, nameOf(old)), id = freePattern(project, name)
  return {
    label: `Made ${nameOf(old)} on ${nameOf(use.layer)} its own pattern`, pattern: id,
    ops: [{ op: 'add', to: 'patterns', item: { ...structuredClone(old), id, name } as Obj }, { op: 'set', at: `${listOf(use.track)}/${use.placement.id}/pattern`, value: id }],
  }
}

export const rename = (pattern: Pattern, name: string): Change => ({ label: `Renamed ${nameOf(pattern)} to ${name}`, ops: [{ op: 'set', at: `patterns/${pattern.id}/name`, value: name }] })

/** Removes a pattern with all its placements, because the engine refuses a placement of nothing. */
export const discard = (project: Project, pattern: Pattern): Change => ({
  label: `Removed ${nameOf(pattern)}`,
  ops: [...uses(project, pattern.id).map((u): Op => ({ op: 'remove', at: `${listOf(u.track)}/${u.placement.id}` })), { op: 'remove', at: `patterns/${pattern.id}` }],
})

/**
 * Changes the length of a pattern. Notes after a new end stay in the project, silent, so making it longer again brings
 * them back. "repeat" copies what is there into the new part. Placements without a length of their own follow by
 * themselves, so the ones that showed the pattern exactly once follow too, unless they would run into the next one.
 */
export function resize(project: Project, pattern: Pattern, beats: number, repeat = false): Change {
  const ops: Op[] = [{ op: 'set', at: `patterns/${pattern.id}/beats`, value: beats }]
  if (repeat && beats > pattern.beats) {
    const heard = (pattern.notes ?? []).filter(n => beatOf(n) < pattern.beats), notes = [...heard]
    for (let k = 1; k * pattern.beats < beats - 1e-6; ++k)
      for (const { id: _, ...n } of heard) { const beat = tidy(beatOf(n) + k * pattern.beats); if (beat < beats) notes.push({ ...n, beat }) }
    ops.push({ op: 'set', at: `patterns/${pattern.id}/notes`, value: notes as Obj[] })
  }
  for (const { track, layer, placement: p } of uses(project, pattern.id)) {
    if (p.beats === undefined || Math.abs(p.beats - pattern.beats) > 1e-6) continue
    const start = p.beat ?? 0, next = Math.min(Infinity, ...(layer.source?.placements ?? []).filter(q => q !== p && (q.beat ?? 0) > start + 1e-6).map(q => q.beat ?? 0))
    const to = Math.max(Math.min(p.beats, beats), Math.min(beats, next - start))
    if (to !== p.beats) ops.push({ op: 'set', at: `${listOf(track)}/${p.id}/beats`, value: tidy(to) })
  }
  return { label: `${nameOf(pattern)} is now ${beats} ${beats === 1 ? 'beat' : 'beats'} long`, ops }
}

/** When a layer starts in the film, in seconds. Its beats and seconds count from there. */
export function startOf(project: Project, track: string): number {
  let start = 0, list: Layer[] | undefined = project.tracks
  for (const id of track.split('/')) {
    const layer: Layer | undefined = list?.find(l => l.id === id)
    start += (layer?.start ?? 0) + (layer?.clips?.[0]?.start ?? 0)
    list = layer?.children
  }
  return start
}

/** Turns the loose notes of a track into a pattern in the same place, so that they can be edited and used again. */
export function gather(project: Project, track: string, layer: Layer, tempo: Tempo): Change & { pattern: string; placement?: string } | undefined {
  const first = tempo.beats(startOf(project, track)), start = startOf(project, track)
  const notes = (layer.source?.notes ?? []).map((n): Note => {
    if (!('start' in n || 'length' in n)) return n as Note
    const { start: at = 0, length = 0.5, ...rest } = n, beat = tempo.beats(start + at) - first
    return { ...rest, beat: tidy(beat), beats: tidy(tempo.beats(start + at + length) - first - beat) }
  })
  if (!notes.length) return undefined
  const bar = tempo.bar(first).beats, from = Math.floor(Math.min(...notes.map(beatOf)) / bar + 1e-6) * bar
  const beats = Math.max(1, Math.ceil((Math.max(...notes.map(n => beatOf(n) + beatsOf(n))) - from) / bar - 1e-6)) * bar
  const made = create(project, nameOf(layer), beats, { track, layer, beat: from }, notes.map(n => ({ ...n, beat: tidy(beatOf(n) - from) })))
  return { ...made, label: `Made a pattern of the notes of ${nameOf(layer)}`, ops: [...made.ops, { op: 'set', at: `${track}/source/notes`, value: [] }] }
}
