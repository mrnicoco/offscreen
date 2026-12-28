import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { apply, type Obj, type Op } from '../../../server/src/address.ts'
import { Tempo } from '../core/time.ts'
import type { Project } from '../core/types.ts'
import { moveTrack } from './moveTrack.ts'
import { addClip, asClip, copyTo, cut, fade, moveTo, toTrack, trimEnd, trimStart } from './parts.ts'
import { layerAt, partsOf, rowsOf } from './rows.ts'

const read = (name: string) => JSON.parse(readFileSync(new URL(`../../../engine/examples/${name}.json`, import.meta.url), 'utf8')) as Project
const after = (project: Project, ops: Op[]) => { const p = structuredClone(project); for (const op of ops) apply(p as unknown as Obj, op); return p }
const see = (project: Project, at: string) => {
  const row = rowsOf(project, () => true).find(r => r.at === at)!
  return partsOf(row, project, new Tempo(project))
}
const times = (project: Project, at: string) => see(project, at).map(p => [Number(p.start.toFixed(4)), Number(p.end.toFixed(4))])

test('rows know what they are, and where their layers play', () => {
  const rows = rowsOf(read('orbit-ring'), () => true), kinds = Object.fromEntries(rows.map(r => [r.at, r.kind]))
  assert.equal(kinds.music, 'group')
  assert.equal(kinds['music/climb'], 'track')
  assert.equal(kinds['music/climb/voice-1'], 'layer')
  assert.equal(kinds.break, 'track')
  assert.equal(kinds.hall, 'bus')
  assert.equal(rows.find(r => r.at === 'break/impact')!.runs[0]!.zero, 8)
  assert.equal(rows.find(r => r.at === 'drums/skin')!.runs[1]!.zero, 4.75)
})

test('patterns are placed in beats from the start of their track', () => {
  const p = read('patterns'), at = 60 / 112
  assert.deepEqual(times(p, 'drums').map(t => t.map(x => Math.round(x / at))), [[0, 4], [4, 28], [28, 30]])
  p.tracks[0]!.start = at
  assert.deepEqual(times(p, 'drums').map(t => t.map(x => Math.round(x / at))), [[1, 5], [5, 29], [29, 31]])
})

test('a clip is moved, trimmed and cut without moving its sound', () => {
  let p = read('orbit-ring'), tempo = new Tempo(p)
  p = after(p, [moveTo(see(p, 'drums')[0]!, 4.25, tempo)])
  assert.equal(see(p, 'drums')[0]!.start, 4.25)
  const zero = see(p, 'drums')[0]!.zero
  p = after(p, trimStart(see(p, 'drums')[0]!, 4.35, tempo))
  assert.equal(see(p, 'drums')[0]!.zero.toFixed(4), zero.toFixed(4))
  p = after(p, trimEnd(see(p, 'drums')[0]!, 4.6, tempo))
  assert.deepEqual(times(p, 'drums')[0], [4.35, 4.6])
  const pieces = cut(p, tempo, see(p, 'drums')[0]!, 4.5)!
  p = after(p, pieces.ops)
  assert.deepEqual(times(p, 'drums').slice(0, 2), [[4.35, 4.5], [4.5, 4.6]])
  assert.equal(see(p, 'drums')[1]!.zero.toFixed(4), zero.toFixed(4))
})

test('a pattern keeps its notes in place when its start is trimmed or it is cut', () => {
  let p = read('patterns'), tempo = new Tempo(p)
  const [first, second] = [tempo.seconds(5), tempo.seconds(10.5)]
  p = after(p, trimStart(see(p, 'drums')[1]!, first, tempo))
  assert.deepEqual({ ...layerAt(p, 'drums')!.source!.placements![1] }, { id: 'b', pattern: 'beat', beat: 5, beats: 23, offset: 1 })
  p = after(p, cut(p, tempo, see(p, 'drums')[1]!, second)!.ops)
  assert.deepEqual(layerAt(p, 'drums')!.source!.placements!.filter(x => x.id.startsWith('b')), [{ id: 'b', pattern: 'beat', beat: 5, beats: 5.5, offset: 1 }, { id: 'b-2', pattern: 'beat', beat: 10.5, beats: 17.5, offset: 2.5 }])
})

test('copies get free names, also on another track', () => {
  const p = read('patterns'), tempo = new Tempo(p), part = see(p, 'bass')[0]!
  const { ops, items } = copyTo(p, tempo, [{ part, start: tempo.seconds(28) }, { part, start: tempo.seconds(30) }])
  assert.deepEqual(items, ['bass/source/placements/a-2', 'bass/source/placements/a-3'])
  assert.equal(see(after(p, ops), 'bass').length, 4)
  const moved = toTrack(p, tempo, part, tempo.seconds(28), 'answer')
  assert.equal(moved.item, 'answer/source/placements/a-2')
  assert.equal(see(after(p, moved.ops), 'bass').length, 1)
})

test('a sound without clips becomes one when it needs to', () => {
  const p = read('orbit-ring'), tempo = new Tempo(p), { part, ops } = asClip(see(p, 'break')[0]!, p)
  const q = after(p, [...ops, ...fade(part, 'out', 0.5)])
  assert.equal(see(q, 'break')[0]!.fadeOut, 0.5)
  assert.equal(see(q, 'break')[0]!.start, 8)
  const twice = after(p, addClip(layerAt(p, 'break')!, 'break', 12, 8).ops)
  assert.deepEqual(see(twice, 'break').map(x => x.start), [8, 12])
  assert.ok(tempo)
})

test('a track that moves into a group keeps what others know about it', () => {
  const project = {
    offscreen: 1, length_seconds: 10, comments: [{ id: 'c', at_seconds: 1, address: 'boom/body', text: '?' }],
    tracks: [
      { id: 'boom', children: [{ id: 'body', source: { type: 'tone' } }], sends: [{ to: 'hall' }] },
      { id: 'rain', level_db: { value: 0, modulators: [{ id: 'duck', type: 'follow', track: 'boom/body', depth: -6 }] } },
      { id: 'sfx', kind: 'group', children: [{ id: 'boom', source: { type: 'noise' } }] }, { id: 'hall', kind: 'bus' },
    ],
  } as unknown as Project
  const { ops, at } = moveTrack(project, 'boom', 'sfx')!, after = structuredClone(project)
  for (const op of ops) apply(after as unknown as Obj, op)
  assert.equal(at, 'sfx/boom-2')
  assert.deepEqual(after.tracks.map(t => t.id), ['rain', 'sfx', 'hall'])
  assert.equal((after.tracks[0]!.level_db as { modulators: { track: string }[] }).modulators[0]!.track, 'sfx/boom-2/body')
  assert.equal(after.comments![0]!.address, 'sfx/boom-2/body')
  assert.equal(moveTrack(project, 'sfx', 'sfx'), undefined)
})
