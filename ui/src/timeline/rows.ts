// What the timeline shows: one row for each layer that is open, and in it the parts that can be seen and moved.
import type { Clip, Layer, Pattern, Placement, Project } from '../core/types.ts'
import { families } from '../core/colour.ts'
import type { Tempo } from '../core/time.ts'

export type RowKind = 'group' | 'track' | 'layer' | 'bus'
export type Row = {
  at: string
  layer: Layer
  kind: RowKind
  depth: number
  colour: string
  folds: boolean  // has something inside
  open: boolean
  runs: Run[]
}
// One time that a layer plays: `zero` is the second of the film where its own time begins, and it is heard between `from` and `to`.
export type Run = { zero: number; from: number; to: number; absent?: boolean }

export type Part = {
  at: string  // a clip or a placement, or the layer itself when it simply plays from its start
  kind: 'clip' | 'placement' | 'sound'
  track: string
  start: number
  end: number
  zero: number
  open: boolean   // no length of its own: it ends when its sound does
  absent: boolean // this clip leaves the layer out
  name: string
  gain: number
  fadeIn: number
  fadeOut: number
  mute: boolean
  item?: Clip | Placement
  pattern?: Pattern
}

export const title = (l: Layer) => l.name || l.id.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase())
export const placementsOf = (l: Layer): Placement[] => (l.source?.placements as Placement[] | undefined) ?? []
export const playsNotes = (l: Layer) => l.source?.type === 'drums' || l.source?.type === 'synth' || l.source?.type === 'sampler' || (l.source?.type === 'plugin' && !l.source.file)

export function kindOf(l: Layer, depth: number, parent?: RowKind): RowKind {
  if (l.kind === 'group' || l.kind === 'bus' || l.kind === 'track') return l.kind
  if (parent && parent !== 'group') return 'layer'
  const holdsTracks = !l.clips && !l.source && l.children?.some(c => c.clips || c.kind === 'track' || placementsOf(c).length)
  return holdsTracks ? 'group' : depth === 0 || parent === 'group' ? 'track' : 'layer'
}

// The moments when a layer plays inside the runs of what holds it.
function runsIn(l: Layer, outside: Run[]): Run[] {
  return outside.map(o => { const zero = o.zero + (l.start ?? 0); return { ...o, zero, from: Math.max(o.from, zero) } })
}
function runsOfClips(l: Layer, runs: Run[]): { run: Run; clip: Clip }[] {
  return runs.flatMap(r => (l.clips ?? []).map(clip => {
    const from = r.zero + (clip.start ?? 0)
    return { clip, run: { zero: from - (clip.offset ?? 0), from, to: Math.min(r.to, clip.length ? from + clip.length : Infinity) } }
  }))
}

export function rowsOf(project: Project, isOpen: (at: string, kind: RowKind) => boolean): Row[] {
  const out: Row[] = []
  const walk = (list: Layer[], outside: string, depth: number, runs: Run[], colour: string | undefined, parent: RowKind | undefined, inClips?: Clip[]) => {
    for (const layer of list) {
      const at = outside + layer.id, kind = kindOf(layer, depth, parent), folds = !!layer.children?.length
      const mine = colour && kind === 'layer' ? colour : layer.colour ?? colour ?? (kind === 'bus' ? families.bus : playsNotes(layer) ? families.score : undefined)
      const here = runsIn(layer, runs).map((r, i) => (inClips?.[i]?.layers && !inClips[i]!.layers!.includes(layer.id) ? { ...r, absent: true } : r))
      const open = folds && isOpen(at, kind)
      out.push({ at, layer, kind, depth, colour: mine ?? (kind === 'group' && layer.children?.some(playsNotes) ? families.score : families.sound), folds, open, runs: here })
      if (!open) continue
      const clips = layer.clips ? runsOfClips(layer, here) : undefined
      walk(layer.children!, `${at}/`, depth + 1, clips ? clips.map(c => c.run) : here, mine ?? (kind === 'group' ? undefined : families.sound), kind, clips?.map(c => c.clip))
    }
  }
  walk(project.tracks, '', 0, [{ zero: 0, from: 0, to: Infinity }], undefined, undefined)
  return out
}

// How long a layer sounds, from its own start. The server measures it, and this is a guess for the time before the answer.
export function guess(l: Layer): number {
  const base = (x: unknown): number => (typeof x === 'number' ? x : typeof x === 'object' && x && 'value' in x ? Number(x.value) : 0)
  let end = 0
  if (l.source) {
    const { type } = l.source, decay = base(l.source.decay_s)
    end = (type === 'tone' || type === 'noise') && decay > 0 ? base(l.source.attack_s) + base(l.source.hold_s) + decay : Infinity
  }
  for (const c of l.children ?? []) end = Math.max(end, (c.start ?? 0) + guess(c))
  return end || Infinity
}

export function partsOf(row: Row, project: Project, tempo: Tempo, lasts: (at: string, layer: Layer) => number = (_, l) => guess(l)): Part[] {
  const { layer, at, runs } = row, film = project.length_seconds
  const base = { track: at, absent: false, gain: 0, fadeIn: 0, fadeOut: 0, mute: false }
  if (layer.clips) {
    const all = runsOfClips(layer, runs).map(({ run, clip }): Part => {
      const open = !clip.length
      return {
        ...base, at: `${at}/clips/${clip.id}`, kind: 'clip', item: clip, start: run.from, zero: run.zero, open,
        end: Math.min(open ? Math.max(run.from + 0.05, run.zero + lasts(at, layer)) : run.to, Math.max(film, run.from + 0.05)),
        name: clip.name || title(layer), gain: clip.gain_db ?? 0, fadeIn: clip.fade_in_s ?? 0, fadeOut: clip.fade_out_s ?? 0, mute: !!clip.mute,
      }
    }).sort((a, b) => a.start - b.start)
    // A sound that rings into the next clip is drawn up to there.
    return all.map((p, i) => { const next = all[i + 1]; return p.open && next && next.start < p.end && next.start > p.start ? { ...p, end: next.start } : p })
  }
  if (playsNotes(layer) && placementsOf(layer).length) return runs.flatMap(run => {
    const first = tempo.beats(run.zero)
    return placementsOf(layer).flatMap((p): Part[] => {
      const pattern = project.patterns?.find(x => x.id === p.pattern)
      if (!pattern) return []
      const beat = first + (p.beat ?? 0), start = tempo.seconds(beat)
      return [{
        ...base, at: `${at}/source/placements/${p.id}`, kind: 'placement', item: p, pattern, start, zero: start, open: false,
        end: tempo.seconds(beat + (p.beats ?? pattern.beats)), name: pattern.name || pattern.id, gain: p.gain_db ?? 0,
        fadeIn: p.fade_in_s ?? 0, fadeOut: p.fade_out_s ?? 0, mute: !!p.mute,
      }]
    })
  })
  if (row.kind === 'group' || row.kind === 'bus' || layer.key !== undefined) return []
  if (playsNotes(layer) && !(layer.source?.notes as unknown[] | undefined)?.length) return []
  return runs.map((run): Part => ({
    ...base, at, kind: 'sound', start: run.from, zero: run.zero, open: true, absent: !!run.absent, name: row.kind === 'layer' ? '' : title(layer),
    end: Math.min(run.to, film, Math.max(run.from + 0.05, run.zero + lasts(at, layer))),
  }))
}

export const layerAt = (project: Project, at: string): Layer | undefined => {
  let list: Layer[] | undefined = project.tracks, found: Layer | undefined
  for (const id of at.split('/')) { found = list?.find(l => l.id === id); if (!found) return undefined; list = found.children }
  return found
}
