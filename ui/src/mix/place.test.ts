import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, type Obj as ServerObj } from '../../../server/src/address.ts'
import { curveAt } from '../sound/evaluate.ts'
import type { Obj, Op, Spec } from '../sound/types.ts'
import { aroundPicture, fromAbove, labels, onScreen, opens, type Place, put, recorded, type Sound, soundOf, sounds, still, together, turning, wayOf } from './place.ts'

const specs = { azimuth_deg: { initial: 0, low: -180, high: 180, round: true }, elevation_deg: { initial: 0, low: -90, high: 90 }, distance_m: { initial: 2, low: 0.5, high: 50 }, width_deg: { initial: 60, low: 0, high: 360 } } as unknown as Record<string, Spec>
const source = { type: 'tone' }
const project = (group: Obj = {}, child: Obj = {}, more: Obj[] = []): Obj => ({ tracks: [{ id: 'music', kind: 'group', children: [{ id: 'a', source, ...child }, { id: 'b', source }], ...group }, ...more] } as unknown as Obj)
const places = (p: Obj) => sounds(p).map(s => s.at)
const place = (az: number, el = 0, d = 2, w = 60): Place => ({ az, el, d, w })
const near = (a: number, b: number, by = 0.11) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`)
const track = (layer: Obj, groups: string[] = []): Sound => ({ at: 'a', layer: { id: 'a', ...layer }, name: 'a', kind: 'track', groups })
const valueAt = (ops: ReturnType<typeof put>, at: string) => (ops.find(o => 'at' in o && o.at === at) as { value: unknown } | undefined)?.value

test('a group opens unless something mixes its tracks', () => {
  assert.deepEqual(places(project()), ['music/a', 'music/b'])
  assert.deepEqual(places(project({ inserts: [{ id: 'eq', type: 'eq' }] }, { azimuth_deg: 40 })), ['music'])
  assert.deepEqual(places(project({}, { azimuth_deg: 40 }, [{ id: 'x', source, sends: [{ to: 'music' }] } as unknown as Obj])), ['music', 'x'])
  assert.deepEqual(places(project({ width_deg: 120 })), ['music'])
  assert.deepEqual(places(project({ width_deg: 120 }, { azimuth_deg: 40 })), ['music/a', 'music/b'])
  assert.equal(opens({ tracks: [] } as unknown as Obj, { id: 'a', source } as unknown as Obj, 'a'), false)
})
test('the parts of a sound lead to the sound', () => {
  const all = sounds(project(), true)
  assert.equal(soundOf(all, 'music/a/body')?.at, 'music/a')
  assert.equal(soundOf(all, 'music')?.at, 'music')
  assert.equal(soundOf(all, 'master'), undefined)
})
test('a group turns its sounds and brings them nearer', () => {
  assert.deepEqual(together(place(150, 10, 4), [place(60, 5, 1)]), place(-150, 15, 2))
})
test('a sound arrives where it is put, also in a group and while it moves', () => {
  for (const [value, own] of [[20, 20], [{ value: 20, curve: [[0, 30]] }, 50]] as const) {
    const s = track({ azimuth_deg: value } as unknown as Obj, ['g']), group = place(100, 20, 4)
    const ops = put(s, specs, { own: place(own), heard: together(place(own), [group]) }, { az: -170, el: 30, d: 3 })
    const base = valueAt(ops, 'a/azimuth_deg') as number
    near(together(place(base + own - 20, valueAt(ops, 'a/elevation_deg') as number, valueAt(ops, 'a/distance_m') as number), [group]).az, -170)
    near(valueAt(ops, 'a/elevation_deg') as number, 10)
    near(valueAt(ops, 'a/distance_m') as number, 1.5)
  }
})
test('what moves a sound can be chosen and taken away', () => {
  const now = track({ distance_m: 3 } as unknown as Obj), layer = () => now.layer, all = { tracks: [now.layer] }
  const change = (ops: Op[]) => { for (const o of ops) apply(all as unknown as ServerObj, o as never) }  // as the server does it
  assert.equal(wayOf(layer()), 'still')
  change(turning(now, place(30), 16))
  assert.equal(wayOf(layer()), 'turn')
  change(turning(now, place(-77), 8))
  assert.equal((layer().azimuth_deg as Obj).value, 30)  // another speed keeps the start
  change(onScreen(now, place(30), [], 'point-1'))
  assert.equal(wayOf(layer()), 'film')
  change(still(now, place(200, 5)))
  assert.equal(wayOf(layer()), 'still')
  assert.deepEqual(layer().azimuth_deg, { value: -160 })
  assert.equal(layer().distance_m, 3)
})
test('a recorded turn goes on past the back', () => {
  const taken = Array.from({ length: 101 }, (_, i) => ({ t: i / 10, own: { az: ((i * 7.2 + 180) % 360) - 180, d: 2 + i / 100 } }))
  const ops = recorded(track({}), specs, taken), az = valueAt(ops, 'a/azimuth_deg') as { value: number; curve: [number, number][] }
  assert.ok(az.curve.length < 12)
  for (const t of [1, 4, 6, 9.5]) near(az.value + curveAt(az.curve, t), t * 72, 6)
  assert.deepEqual(recorded(track({}), specs, taken.slice(0, 1)), [])
})
test('both views lead back to the same place', () => {
  const top = fromAbove(460, 420), wall = aroundPicture(600, 420, 16 / 9)
  for (const az of [-170, -90, -20, 0, 15, 45, 135]) {
    const t = top.from(...top.to(place(az, 0, 3))), w = wall.from(...wall.to(place(az, -40)))
    near(t.az!, az); near(t.d!, 3); near(w.az!, az); near(w.el!, -40)
  }
  assert.ok(top.to(place(90))[0] < top.cx && wall.to(place(90))[0] < wall.x(0))  // left is left
})
test('names keep away from each other', () => {
  const found = labels([{ x: 200, y: 200, w: 60 }, { x: 200, y: 200, w: 60 }], 400, 400)
  assert.notEqual(found[0]!.choice, found[1]!.choice)
})
