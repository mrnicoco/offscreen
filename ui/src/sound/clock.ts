// When the own time of a layer began. Curves, LFOs and notes inside a layer count from there.
import type { Project } from '../core/types.ts'
import { idOf, objects, type Obj } from './types.ts'

const number = (x: unknown) => (typeof x === 'number' ? x : 0)

// A track with clips has two clocks: its level, effects and sends count from the track, and what it plays counts from the clip.
// Of several clips, this takes the one that sounds at `now`, or else the last one before it, or else the first.
export function startOf(root: Project | Obj, address: string, now: number): number {
  const project = root as Obj, parts = address.split('/')
  let list = objects(project.tracks), start = 0
  for (let i = 0; i < parts.length; ++i) {
    const layer = list.find(l => idOf(l) === parts[i])
    if (!layer) break
    start += number(layer.start)
    const next = parts[i + 1], children = objects(layer.children)
    const inside = next === 'source' || children.some(c => idOf(c) === next)
    const clips = objects(layer.clips)
    if (inside && clips.length) {
      const child = next === 'source' ? undefined : next
      const heard = clips.filter(c => !child || !Array.isArray(c.layers) || c.layers.includes(child))
      const sorted = (heard.length ? heard : clips).map(c => ({ at: start + number(c.start), offset: number(c.offset) })).sort((a, b) => a.at - b.at)
      const clip = sorted.filter(c => c.at <= now).at(-1) ?? sorted[0]
      start = clip.at - clip.offset
    }
    list = children
  }
  return start
}
