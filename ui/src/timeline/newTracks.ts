// New tracks to start from. Every sound is made of layers that can be opened and changed.
import type { Catalogue, Layer, Obj, Op, Project } from '../core/types.ts'
import { fresh } from '../sound/edits.ts'
import { layerAt } from './rows.ts'

type Made = Omit<Layer, 'id'>
const layer = (id: string, source: Obj, more: Obj = {}): Layer => ({ id, source, ...more }) as unknown as Layer

export const newTracks: { name: string; hint: string; make: (catalogue: Catalogue, at: number) => Made }[] = [
  { name: 'Sound effect', hint: 'body, air', make: (_, at) => ({
    name: 'New SFX', kind: 'track', clips: [{ id: 'first', start: at }],
    children: [layer('body', { type: 'tone', hz: { value: 55, curve: [[0, 60, 'smooth'], [0.12, 0]] }, attack_s: 0.002, decay_s: 1.2 }), layer('air', { type: 'noise', attack_s: 0.005, decay_s: 0.6 }, { level_db: -14 })],
  }) },
  { name: 'Drums', hint: 'plays patterns', make: catalogue => ({
    name: 'Drums', kind: 'track', source: { type: 'drums', placements: [] }, children: structuredClone(catalogue.drum_kit ?? []) as unknown as Layer[],
  } as unknown as Made) },
  { name: 'Synth', hint: 'plays patterns', make: () => ({ name: 'Synth', kind: 'track', level_db: -10, source: { type: 'synth', cutoff_hz: 2500, attack_s: 0.01, release_s: 0.3, placements: [] } } as unknown as Made) },
  { name: 'Reverb', hint: 'other tracks send to it', make: () => ({ name: 'Reverb', kind: 'bus', inserts: [{ type: 'reverb', decay_s: 2 }] } as unknown as Made) },
  { name: 'Group', hint: 'holds tracks', make: () => ({ name: 'Group', kind: 'group', children: [] } as unknown as Made) },
]

// Where a new track goes: into the group that holds the chosen layer, or beside the others.
export function placeFor(project: Project, chosen: string): string {
  const parts = chosen.split('/')
  for (let n = parts.length; n > 0; --n) { const at = parts.slice(0, n).join('/'), l = layerAt(project, at); if (l?.kind === 'group') return at }
  return ''
}
// Sound effects belong to the SFX and instruments to the score, unless another group of the person's own is chosen.
export function homeOf(project: Project, chosen: string, name: string): string {
  const kinds: Record<string, RegExp> = { 'Sound effect': /^(sfx|fx|effects|sound effects)$/i, Drums: /^(score|music)$/i, Synth: /^(score|music)$/i }
  const find = (words?: RegExp) => words && project.tracks.find(t => t.kind === 'group' && words.test(t.name ?? t.id))?.id, home = find(kinds[name]), into = placeFor(project, chosen)
  if (name === 'Group' || name === 'Reverb') return ''
  const other = [/^dialogue$/i, ...Object.values(kinds)].some(words => find(words) === into)
  return home && (!into || other) ? home : into
}
export function addTrack(project: Project, item: Made, into: string): { ops: Op[]; at: string } {
  const list = into ? layerAt(project, into)?.children ?? [] : project.tracks, id = fresh([...list.map(l => l.id), 'master', 'source', 'level_db', 'pan'], item.name ?? 'track')
  // Reverbs stay at the end, as the others send to them.
  const before = item.kind === 'bus' ? undefined : list.find(l => l.kind === 'bus')?.id
  const used = new Set(list.map(l => l.name)), stem = item.name ?? 'Track'
  let name = stem
  for (let n = 2; used.has(name); ++n) name = `${stem} ${n}`
  return { at: into ? `${into}/${id}` : id, ops: [{ op: 'add', to: into ? `${into}/children` : 'tracks', item: { id, ...item, name } as unknown as Obj, ...(before ? { before } : {}) }] }
}
