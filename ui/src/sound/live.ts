// The value of any setting at the moment that is heard, for knobs, graphs and the movement of a setting.
import { studio } from '../core/studio.ts'
import { Tempo } from '../core/time.ts'
import type { Catalogue, Placement, Project } from '../core/types.ts'
import { onTrack, patternAt } from '../notes/patterns.ts'
import { pitchOf } from '../notes/notes.ts'
import { type Found, resolve } from './address.ts'
import { startOf } from './clock.ts'
import { type Around, isMoved, type Mover, mover } from './evaluate.ts'
import { isObj, objects, type Obj } from './types.ts'

const keyOf = (pitch: unknown) => Math.round(pitchOf(pitch as number | string))

export type Reading = Found & { moved: boolean; read(t: number): number }  // t is in the layer's own time

let known: { project: Project | null; catalogue: Catalogue | null; readings: Map<string, Reading | undefined>; notes: Map<string, number[]> } =
  { project: null, catalogue: null, readings: new Map(), notes: new Map() }

// When the notes of a layer start, in its own time. An envelope can restart with each of them.
function noteTimes(project: Project, found: Found): number[] {
  const parts = found.layer.split('/')
  const pad = found.trail.filter(s => s.kind === 'layer').at(-1)!
  let layer = resolve(project, known.catalogue!, found.layer)?.value as Obj | undefined, only: number | undefined, id = parts.at(-1)!
  if (layer?.key !== undefined) {  // a pad plays the notes of its drum track
    only = keyOf(layer.key); id = pad.at.split('/').at(-1)!
    layer = resolve(project, known.catalogue!, parts.slice(0, -1).join('/'))?.value as Obj | undefined
  }
  if (!isObj(layer?.source)) return []
  const tempo = new Tempo(project), start = startOf(project, found.at, 0), out: number[] = []
  const plays = (pitch: unknown) => only === undefined || keyOf(pitch) === only
  for (const n of objects(layer.source.notes)) if (plays(n.pitch)) out.push(typeof n.start === 'number' ? n.start : tempo.seconds(tempo.beats(start) + Number(n.beat ?? 0)) - start)
  for (const p of objects(layer.source.placements) as unknown as Placement[]) {
    const pattern = patternAt(project, p.pattern)
    if (!pattern || p.mute || (only !== undefined && p.layers && !p.layers.includes(id))) continue
    const from = p.beat ?? 0, end = p.beats ?? pattern.beats
    for (const n of pattern.notes ?? []) {
      if (!plays(n.pitch)) continue
      const first = onTrack(n.beat ?? 0, { ...p, beat: 0 }, pattern)
      if (first !== undefined) for (let b = first; b < end; b += pattern.beats) out.push(tempo.seconds(tempo.beats(start) + from + b) - start)
    }
  }
  return out.sort((a, b) => a - b)
}
// What a moving setting depends on besides itself.
export function aroundOf(address: string): Around | undefined {
  const { project, catalogue } = studio.state
  if (!project || !catalogue) return undefined
  const tempo = new Tempo(project)
  return {
    catalogue, fps: tempo.fps, beats: t => tempo.beats(t), start: () => startOf(project, address, studio.now()), loudness: track => studio.peak(track),
    signals: Object.fromEntries((project.signals ?? []).map(s => [s.id, s])),
  }
}
export function readingOf(address: string): Reading | undefined {
  const { project, catalogue } = studio.state
  if (!project || !catalogue) return undefined
  if (known.project !== project || known.catalogue !== catalogue) known = { project, catalogue, readings: new Map(), notes: new Map() }
  if (known.readings.has(address)) return known.readings.get(address)
  const found = resolve(project, catalogue, address)
  let reading: Reading | undefined
  if (found?.spec) {
    let notes = known.notes.get(found.layer)
    if (!notes && JSON.stringify(found.value ?? 0).includes('every_note')) known.notes.set(found.layer, notes = noteTimes(project, found))
    let move: Mover | undefined
    const { value, spec } = found
    reading = { ...found, moved: isMoved(value), read: t => (move ??= mover(value, spec!, { ...aroundOf(address)!, notes }))(t) }
  }
  known.readings.set(address, reading)
  return reading
}

export const layerTime = (address: string, now = studio.now()) => (studio.state.project ? now - startOf(studio.state.project, address, now) : 0)
export function valueNow(address: string): number {
  const r = readingOf(address)
  return r ? r.read(r.moved ? layerTime(address) : 0) : 0
}
