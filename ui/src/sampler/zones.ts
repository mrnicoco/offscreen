// The recordings of a group as boxes on a map: from left to right the keys, and from soft to loud the velocities.
import { idOf, objects, type Obj, type Op } from '../sound/types.ts'
import { pitchOf } from '../notes/notes.ts'

export type Box = { id: string; low: number; high: number; soft: number; loud: number; root: number }
export type Side = 'body' | 'low' | 'high' | 'soft' | 'loud'

const limit = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x))
const tidy = (x: number) => Number(x.toFixed(3))
const pair = (x: unknown, low: number, high: number): [number, number] => (Array.isArray(x) ? [pitchOf(x[0]), pitchOf(x[1])] : [low, high])

export function boxOf(zone: Obj): Box {
  const [low, high] = pair(zone.keys, 0, 127), [soft, loud] = pair(zone.velocities, 0, 1)
  return { id: idOf(zone), low, high, soft, loud, root: zone.root === undefined ? (zone.keys ? low : 60) : pitchOf(zone.root as number | string) }
}
export const boxesOf = (group: Obj): Box[] => objects(group.zones).map(boxOf)

// The boxes at one spot, the last one first, as it is drawn above the others.
export const under = (boxes: Box[], key: number, velocity: number): Box[] => boxes.filter(b => key >= b.low && key <= b.high && velocity >= b.soft && velocity <= b.loud).reverse()

// Pulls one side of some boxes, or moves them. They keep their size at the end of the map, and moved sounds keep their pitch: the root goes along.
export function pulled(boxes: Box[], side: Side, keys: number, velocity: number): Box[] {
  const least = 1 / 127
  if (side === 'body') {
    const k = limit(Math.round(keys), -Math.min(...boxes.map(b => b.low)), 127 - Math.max(...boxes.map(b => b.high)))
    const v = limit(velocity, -Math.min(...boxes.map(b => b.soft)), 1 - Math.max(...boxes.map(b => b.loud)))
    return boxes.map(b => ({ ...b, low: b.low + k, high: b.high + k, root: b.root + k, soft: tidy(b.soft + v), loud: tidy(b.loud + v) }))
  }
  return boxes.map(b => side === 'low' ? { ...b, low: limit(b.low + Math.round(keys), 0, b.high) } : side === 'high' ? { ...b, high: limit(b.high + Math.round(keys), b.low, 127) }
    : side === 'soft' ? { ...b, soft: tidy(limit(b.soft + velocity, 0, b.loud - least)) } : { ...b, loud: tidy(limit(b.loud + velocity, b.soft + least, 1)) })
}

// What to write for boxes that changed. `at` is the address of the group.
export function written(at: string, before: Box[], after: Box[]): Op[] {
  return after.flatMap((b, i): Op[] => {
    const a = before[i]!, where = `${at}/${b.id}`
    return [
      ...(a.low !== b.low || a.high !== b.high ? [{ op: 'set', at: `${where}/keys`, value: [b.low, b.high] } as Op] : []),
      // Without a root in the project the lowest key was it, so a zone that gets keys must say it.
      ...(a.root !== b.root || a.low !== b.low ? [{ op: 'set', at: `${where}/root`, value: b.root } as Op] : []),
      ...(a.soft !== b.soft || a.loud !== b.loud ? [{ op: 'set', at: `${where}/velocities`, value: [b.soft, b.loud] } as Op] : []),
    ]
  })
}

// The keys that the map shows: all that are used, and at least the 88 of a piano.
export const shown = (boxes: Box[]): [number, number] => [Math.min(21, ...boxes.filter(b => b.low > 0).map(b => b.low)), Math.max(108, ...boxes.filter(b => b.high < 127).map(b => b.high))]
export const black = (key: number) => [1, 3, 6, 8, 10].includes(((key % 12) + 12) % 12)

// ---- The recording of a zone

export type Wave = { peaks: Float32Array; frames: number; rate: number; sound: Float32Array }

// The highest value of each of `parts` stretches.
export function peaksOf(sound: Float32Array, parts: number): Float32Array {
  const out = new Float32Array(parts), each = sound.length / parts
  for (let i = 0; i < parts; ++i) for (let k = Math.floor(i * each); k < Math.min(sound.length, Math.ceil((i + 1) * each)); ++k) out[i] = Math.max(out[i]!, Math.abs(sound[k]!))
  return out
}

// The nearest place where the wave rises through zero, so that a start or a loop doesn't click.
export function quiet(sound: Float32Array, at: number, within = 1200): number {
  for (let d = 0; d <= within; ++d) for (const k of [at + d, at - d]) if (k > 0 && k < sound.length && sound[k - 1]! <= 0 && sound[k]! > 0) return k
  return limit(at, 0, sound.length)
}

// A first loop: from the middle of the recording to where it fades, at the place that sounds most like its own start.
export function firstLoop(sound: Float32Array, rate: number, from = 0, to = sound.length): { from: number; to: number; crossfade: number } {
  const length = to - from, start = quiet(sound, Math.round(from + length * 0.35)), end = Math.round(from + length * 0.8), look = Math.min(Math.round(rate / 20), Math.floor(length * 0.1)), size = Math.min(1024, Math.floor(length * 0.05))
  let best = end, least = Infinity
  for (let k = Math.max(start + 2, end - look); k <= end; k += 1) {
    if (!(sound[k - 1]! <= 0 && sound[k]! > 0)) continue
    let far = 0
    for (let i = 0; i < size && far < least; ++i) { const d = (sound[start + i] ?? 0) - (sound[k + i] ?? 0); far += d * d }
    if (far < least) { least = far; best = k }
  }
  return { from: start, to: best, crossfade: Math.min(Math.round(rate * 0.05), Math.floor((best - start) / 2), start - from) }
}
