// Where a sound is around the listener: 0° is in front, positive is to the left, 180° is behind. This file calculates and
// draws nothing, so the tests can use it. The rules for groups are those of the engine (see engine/README.md).
import { wrap } from '../controls/scale.ts'
import { holdsTracks, layerName } from '../sound/address.ts'
import { baseOf, curveAt, curveOf, isMoved, modulatorsOf, type Point } from '../sound/evaluate.ts'
import * as curves from '../sound/curve.ts'
import { idOf, join, objects, type Json, type Obj, type Op, type Spec } from '../sound/types.ts'

export type Place = { az: number; el: number; d: number; w: number }
export const names = { az: 'azimuth_deg', el: 'elevation_deg', d: 'distance_m', w: 'width_deg' } as const
export const speakers = 2  // metres, where the loudspeakers would stand

export type Sound = { at: string; layer: Obj; name: string; kind: 'track' | 'group' | 'bus'; groups: string[] }  // `groups` turn it, the inner one first

const placed = (l: Obj): boolean => Object.values(names).some(n => l[n] !== undefined)
const placedInside = (l: Obj): boolean => objects(l.children).some(c => placed(c) || (holdsTracks(c) && placedInside(c)))

// Whether the tracks of a group are heard from places of their own. Effects and sends into a group mix its tracks before that.
export function opens(project: Obj, group: Obj, at: string): boolean {
  if (!holdsTracks(group) || !objects(group.children).length || objects(group.inserts).length || receives(project).has(at)) return false
  return group.width_deg === undefined || placedInside(group)  // one wide sound, unless a track in it was placed
}
const known = new WeakMap<Obj, Set<string>>()
function receives(project: Obj): Set<string> {
  let to = known.get(project)
  if (to) return to
  to = new Set()
  const walk = (list: Obj[]) => { for (const l of list) { for (const s of objects(l.sends)) to!.add(String(s.to)); walk(objects(l.children)) } }
  walk(objects(project.tracks))
  known.set(project, to)
  return to
}

// Everything that can be placed, and what of it is heard as one sound.
export function sounds(project: Obj, all = false): Sound[] {
  const out: Sound[] = []
  const walk = (list: Obj[], outside: string, groups: string[]) => {
    for (const layer of list) {
      const at = join(outside, idOf(layer)), open = opens(project, layer, at)
      const sound: Sound = { at, layer, name: layerName(layer), kind: layer.kind === 'group' || layer.kind === 'bus' ? layer.kind : 'track', groups }
      if (all || !open) out.push(sound)
      if (open) walk(objects(layer.children), at, [at, ...groups])
    }
  }
  walk(objects(project.tracks), '', [])
  return out
}
// What a layer belongs to, if it has no place of its own.
export const soundOf = (list: Sound[], at: string): Sound | undefined => list.filter(s => at === s.at || at.startsWith(`${s.at}/`)).sort((a, b) => b.at.length - a.at.length)[0]

export function together(own: Place, groups: Place[]): Place {
  let { az, el, d } = own
  for (const g of groups) az += g.az, el += g.el, d *= g.d / speakers
  return { az: wrap(az), el, d, w: own.w }
}

const round = (x: number, digits: number) => Number(x.toFixed(digits))
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x))
const valueOf = (layer: Obj, key: keyof Place) => layer[names[key]]

// The operations that bring a sound to a place. What moves it stays, and is shifted as a whole.
export function put(sound: Sound, specs: Record<string, Spec>, now: { own: Place; heard: Place }, to: Partial<Place>): Op[] {
  const out: Op[] = [], base = (key: keyof Place) => baseOf(valueOf(sound.layer, key), specs[names[key]])
  const set = (key: keyof Place, value: number) => { out.push({ op: 'set', at: `${sound.at}/${names[key]}`, value }) }
  if (to.az !== undefined) set('az', round(wrap(base('az') + wrap(to.az - now.heard.az)), 1))
  if (to.el !== undefined) set('el', round(clamp(base('el') + to.el - now.heard.el, specs.elevation_deg.low, specs.elevation_deg.high), 1))
  if (to.d !== undefined) set('d', round(clamp(base('d') + to.d * now.own.d / now.heard.d - now.own.d, specs.distance_m.low, specs.distance_m.high), 2))
  return out
}

// ---- What moves it

export type Way = 'still' | 'path' | 'turn' | 'film' | 'other'
const isTurn = (m: Obj) => m.type === 'lfo' && m.shape === 'saw' && Math.abs(Number(m.depth)) === 180
export function wayOf(layer: Obj): Way {
  const mods = modulatorsOf(valueOf(layer, 'az')), others = [...modulatorsOf(valueOf(layer, 'el')), ...modulatorsOf(valueOf(layer, 'd'))]
  if (mods.length === 1 && isTurn(mods[0]) && !others.length) return 'turn'
  if (mods.length === 1 && mods[0].type === 'signal' && others.every(m => m.type === 'signal')) return 'film'
  if (mods.length || others.length) return 'other'
  return (['az', 'el', 'd'] as const).some(k => curveOf(valueOf(layer, k)).length) ? 'path' : 'still'
}
export const beatsOf = (layer: Obj): number => Number(modulatorsOf(valueOf(layer, 'az')).find(isTurn)?.every_beats ?? 0)

const whole = (sound: Sound, key: keyof Place, value: Json): Op => ({ op: 'set', at: `${sound.at}/${names[key]}`, value })
const moving = (value: number, modulator: Obj): Obj => ({ value, modulators: [modulator] })

// A number alone would only change the start of a movement, so what stays is written as an object.
export function still(sound: Sound, own: Place): Op[] {
  return (['az', 'el', 'd'] as const).filter(k => isMoved(valueOf(sound.layer, k))).map(k => whole(sound, k, { value: round(k === 'az' ? wrap(own.az) : own[k], k === 'd' ? 2 : 1) }))
}
// Around the listener once every so many beats, to the right first. It starts from where the sound is put.
export function turning(sound: Sound, own: Place, beats: number): Op[] {
  const before = wayOf(sound.layer) === 'turn' ? baseOf(valueOf(sound.layer, 'az'), { initial: 0 } as Spec) : round(wrap(own.az), 1)
  return [...still(sound, own).filter(o => !('at' in o) || o.at !== `${sound.at}/${names.az}`), whole(sound, 'az', moving(before, { id: 'turn', type: 'lfo', shape: 'saw', every_beats: beats, phase: 0.5, depth: -180 }))]
}
// Stays on a point that was followed in the picture. The picture is 60° wide, as between two loudspeakers.
export const picture = { wide: 30, high: 17 }  // degrees from its middle to its sides
export function onScreen(sound: Sound, own: Place, groups: Place[], point: string): Op[] {
  const g = together({ az: 0, el: 0, d: speakers, w: 0 }, groups), follow = (axis: string, depth: number): Obj => ({ id: 'film', type: 'signal', signal: `${point}-${axis}`, floor: 0, full: 1, smooth_ms: 80, depth })
  return [...still(sound, own).filter(o => 'at' in o && o.at === `${sound.at}/${names.d}`),
    whole(sound, 'az', moving(round(wrap(picture.wide - g.az), 1), follow('x', -2 * picture.wide))),
    whole(sound, 'el', moving(round(clamp(-picture.high - g.el, -90, 90), 1), follow('y', 2 * picture.high)))]
}

// A movement that was made by hand while the film played, as curves. It replaces what was there in that time.
// The mouse arrives in steps, which would give many points. Each value becomes the mean of a fifth of a second.
const smooth = (line: Point[]): Point[] => line.map((p, i) => {
  const by = Math.min(3, i, line.length - 1 - i), near = line.slice(i - by, i + by + 1)
  return [p[0], near.reduce((sum, n) => sum + n[1], 0) / near.length]
})

export type Taken = { t: number; own: Partial<Place> }  // in the time of the layer
export function recorded(sound: Sound, specs: Record<string, Spec>, taken: Taken[]): Op[] {
  const steps = taken.filter((s, i) => i === 0 || s.t > taken[i - 1].t), out: Op[] = []
  if (steps.length < 2) return out
  for (const [key, tolerance] of [['az', 3], ['el', 2], ['d', 0.08]] as const) {
    if (steps[0].own[key] === undefined) continue
    const value = valueOf(sound.layer, key), base = baseOf(value, specs[names[key]]), old = curveOf(value)
    let last = old.length ? curveAt(old, steps[0].t) : 0
    const line = steps.map(({ t, own }): Point => {
      const offset = own[key]! - base
      last = key === 'az' ? last + wrap(offset - last) : offset  // a turn goes on past 180°
      return [t, last]
    })
    // After it, an older path goes on from the turn that it is in now.
    const shift = key === 'az' && old.length ? 360 * Math.round((last - curveAt(old, steps.at(-1)!.t)) / 360) : 0
    const later = steps.at(-1)!.t
    out.push(whole(sound, key, { value: base, curve: curves.draw(old.map((p): Point => (p[0] > later && shift ? [p[0], p[1] + shift, ...(p[2] ? [p[2]] : [])] as Point : p)), smooth(line), tolerance) as unknown as Json }))
  }
  return out
}
export const held = (sound: Sound, own: Partial<Place>): Op[] => (Object.keys(own) as (keyof Place)[]).map(k => whole(sound, k, { value: round(k === 'az' ? wrap(own[k]!) : own[k]!, 2) }))

// ---- The two views

export type Lay = { to(p: Place): [x: number, y: number]; from(x: number, y: number): Partial<Place> }
const rad = Math.PI / 180, inner = 0.16, near = 0.5, far = 8
export const ringOf = (d: number) => clamp(inner + (1 - inner) * Math.log2(d / near) / Math.log2(far / near), inner, 1)
const fromRing = (r: number) => clamp(near * 2 ** ((r - inner) / (1 - inner) * Math.log2(far / near)), near, far)

export type TopLay = Lay & { r: number; cx: number; cy: number }
export function fromAbove(w: number, h: number): TopLay {
  const r = Math.max(40, Math.min(w / 2 - 28, h / 2 - 22)), cx = w / 2, cy = h / 2 + 4
  return {
    r, cx, cy,
    to: p => { const l = ringOf(p.d) * r; return [cx - Math.sin(p.az * rad) * l, cy - Math.cos(p.az * rad) * l] },
    from: (x, y) => ({ az: Math.atan2(cx - x, cy - y) / rad, d: fromRing(Math.hypot(x - cx, y - cy) / r) }),
  }
}

// The picture is drawn larger than what is around it, so its scale differs from the rest.
export type PictureLay = Lay & { x(az: number): number; y(el: number): number; wide: number; high: number }
export function aroundPicture(w: number, h: number, ratio: number): PictureLay {
  const W = Math.max(80, w - 52), H = Math.max(60, h - 58), wide = Math.min(W * 0.4, H * 0.42 * ratio), high = wide / ratio
  const cx = w / 2, top = 18, bottom = top + H, cy = top + (H - high) * 0.6 + high / 2, { wide: pw, high: ph } = picture
  const side = (W - wide) / 2, above = cy - high / 2 - top, below = bottom - cy - high / 2
  return {
    wide, high,
    x: a => { const b = Math.abs(a); return cx - Math.sign(a) * (b <= pw ? b / pw * wide / 2 : wide / 2 + (b - pw) / (180 - pw) * side) },
    y: e => (Math.abs(e) <= ph ? cy - e / ph * high / 2 : e > 0 ? cy - high / 2 - (Math.min(e, 90) - ph) / (90 - ph) * above : cy + high / 2 + (-Math.max(e, -90) - ph) / (90 - ph) * below),
    to(p) { return [this.x(p.az), this.y(p.el)] },
    from: (x, y) => {
      const a = Math.abs(cx - x), e = Math.abs(cy - y)
      return {
        az: Math.sign(cx - x) * (a <= wide / 2 ? a / (wide / 2) * pw : Math.min(180, pw + (a - wide / 2) / side * (180 - pw))),
        el: Math.sign(cy - y) * (e <= high / 2 ? e / (high / 2) * ph : Math.min(90, ph + (e - high / 2) / (y < cy ? above : below) * (90 - ph))),
      }
    },
  }
}

export const sideOf = (az: number) => (Math.abs(az) < 8 ? 'in front' : Math.abs(az) > 172 ? 'behind' : `${Math.round(Math.abs(az))}° ${az > 0 ? 'left' : 'right'}`)
export const words = (p: Place) => `${sideOf(p.az)}${Math.abs(p.el) >= 5 ? `, ${Math.round(Math.abs(p.el))}° ${p.el > 0 ? 'up' : 'down'}` : ''}, ${p.d.toFixed(1)} m`
export const inPicture = (p: Place) => Math.abs(p.az) <= picture.wide && Math.abs(p.el) <= picture.high

// A name takes the first free place beside its sound. `last` keeps it there while nothing better is much better.
export type Label = { x: number; y: number; anchor: 'start' | 'end' | 'middle'; choice: number }
export function labels(points: { x: number; y: number; w: number; last?: number }[], width: number, height: number): Label[] {
  const taken = points.map(p => [p.x - 11, p.y - 11, 22, 22] as const as readonly number[]), h = 16
  return points.map((p, k) => {
    const w = p.w + 6
    const spots: [number, number, Label['anchor'], number, number][] = [[14, -8, 'start', 14, 4], [-14 - w, -8, 'end', -14, 4], [-w / 2, 13, 'middle', 0, 26], [-w / 2, -31, 'middle', 0, -18], [14, 8, 'start', 14, 20], [14, -24, 'start', 14, -12], [-14 - w, 8, 'end', -14, 20], [-14 - w, -24, 'end', -14, -12]]
    let best = 0, least = Infinity
    spots.forEach(([sx, sy], i) => {
      const x = p.x + sx, y = p.y + sy
      let bad = i * 0.5 - (p.last === i ? 3 : 0)
      if (x < 4 || x + w > width - 4) bad += 400
      if (y < 0 || y + h > height - 2) bad += 400
      taken.forEach((t, j) => { if (j !== k) bad += Math.max(0, Math.min(x + w, t[0] + t[2]) - Math.max(x, t[0])) * Math.max(0, Math.min(y + h, t[1] + t[3]) - Math.max(y, t[1])) })
      if (bad < least) least = bad, best = i
    })
    const [sx, sy, anchor, x, y] = spots[best]
    taken.push([p.x + sx, p.y + sy, w, h])
    return { x, y, anchor, choice: best }
  })
}
