import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Note, Project } from '../core/types.ts'
import { barsOf } from './drawPattern.ts'
import { fillRow, hitAt, moveHits, paint, rowsOf } from './drums.ts'
import { quantize, snap, stepAt, stepOf, type Grid } from './grid.ts'
import { copy, lengthen, merge, move, pitchName, pitchOf, remove, strengthen, within } from './notes.ts'
import { create, discard, insidePattern, kindOf, makeOwn, onTrack, place, resize, uses } from './patterns.ts'
import { Recorder } from './recorder.ts'

const sixteenths: Grid = { step: 0.25, triplet: false, snap: true }, triplets: Grid = { step: 0.5, triplet: true, snap: true }
const n = (beat: number, pitch: number | string = 60, more: Partial<Note> = {}): Note => ({ beat, beats: 0.5, pitch, velocity: 0.8, ...more })
const set = (...i: number[]) => new Set(i)

test('pitches are read as the engine reads them', () => {
  assert.deepEqual(['C4', 'A#1', 'Bb1', 'd2', 'C-1', 'B#3'].map(pitchOf), [60, 34, 34, 38, 0, 60])
  assert.equal(pitchName(61), 'C#4')
  assert.throws(() => pitchOf('H2'))
})

test('snap follows the grid, triplets included, unless it is off or held off', () => {
  assert.equal(snap(1.1, sixteenths), 1)
  assert.equal(snap(0.7, triplets), 0.666666667)
  assert.equal(snap(1.1, sixteenths, true), 1.1)
  assert.equal(snap(1.1, { ...sixteenths, snap: false }), 1.1)
  for (let k = 0; k < 96; ++k) assert.equal(stepAt(snap(k * stepOf(triplets), triplets), triplets), k)
})

test('quantize slides by the strength, only the picked notes', () => {
  const notes = [n(0.1), n(1.1)]
  assert.deepEqual(quantize(notes, set(), sixteenths, 4, { strength: 1, swing: 0 }).map(x => x.beat), [0, 1])
  assert.deepEqual(quantize(notes, set(1), sixteenths, 4, { strength: 0.5, swing: 0 }).map(x => x.beat), [0.1, 1.05])
  assert.equal(quantize(notes, set(1), sixteenths, 4, { strength: 1, swing: 0 })[0], notes[0])
})

test('swing delays every second step, and a full swing is a triplet', () => {
  const eighths: Grid = { step: 0.5, triplet: false, snap: true }
  assert.deepEqual(quantize([n(0), n(0.5), n(1), n(1.5)], set(), eighths, 4, { strength: 1, swing: 1 }).map(x => x.beat), [0, 0.666666667, 1, 1.666666667])
})

test('a note played just before the loop starts again goes to the first beat', () => {
  assert.equal(quantize([n(3.95)], set(), sixteenths, 4, { strength: 1, swing: 0 })[0].beat, 0)
})

test('a group keeps its shape at the edges, and other notes stay the same objects', () => {
  const notes = [n(0.5, 10), n(1, 'C4'), n(3)]
  const out = move(notes, set(0, 1), { beats: -2, pitch: -20 }, 4).notes
  assert.deepEqual(out.map(x => [x.beat, x.pitch]), [[0, 0], [0.5, 50], [3, 60]])
  assert.equal(out[2], notes[2])
  assert.equal(move(notes, set(1), { beats: 1, pitch: 0 }, 4).notes[1].pitch, 'C4')
  assert.ok(move(notes, set(0, 2), { beats: 9, pitch: 0 }, 4).notes[2].beat! < 4)
})

test('a copy gets no id of another note and becomes the selection', () => {
  const { notes, picked } = copy([n(0, 60, { id: 'a' }), n(1)], set(0))
  assert.equal(notes.length, 3)
  assert.equal(notes[2].id, undefined)
  assert.deepEqual([...picked], [2])
})

test('lengths and strengths stay inside what the engine accepts', () => {
  assert.ok(lengthen([n(0)], set(0), -9).notes[0].beats! > 0)
  assert.equal(strengthen([n(0)], set(0), v => v + 1).notes[0].velocity, 1)
  assert.equal(remove([n(0), n(1)], set(0)).notes.length, 1)
  assert.deepEqual([...within([n(0), n(1), n(1, 72)], { from: 0.9, to: 1.2, low: 50, high: 65 })], [1])
})

test('two people in one pattern keep both of their changes', () => {
  const before = [n(0), n(1), n(1), n(2)], mine = [n(0), n(1), n(2.5)], theirs = [n(0, 60, { velocity: 0.3 }), n(1), n(1), n(2), n(3)]
  assert.deepEqual(merge(before, mine, theirs), [n(0, 60, { velocity: 0.3 }), n(1), n(3), n(2.5)])
  assert.deepEqual(merge(before, before, theirs), theirs)
})

test('drum rows follow the pads, and written keys without a pad stay visible', () => {
  assert.deepEqual(rowsOf([{ id: 'kick', name: 'Kick', key: 36 }, { id: 'snare', key: 'D2' }], [n(0, 36), n(1, 51)]), [
    { key: 36, name: 'Kick', pad: 'kick' }, { key: 38, name: 'Snare', pad: 'snare' }, { key: 51, name: 'Key 51' }])
})

test('painting leaves no gaps, skips what is there and stops at the end', () => {
  const { notes, picked } = paint([n(0.25, 36)], 36, 3, 0, sixteenths, 4)
  assert.deepEqual(notes.map(x => x.beat), [0.25, 0, 0.5, 0.75])
  assert.equal(picked.size, 3)
  assert.equal(paint([], 36, 14, 40, sixteenths, 4).notes.length, 2)
})

test('a click finds the hit of its square, and a played hit where it is', () => {
  const notes = [n(1, 36), n(2.1, 36), n(1, 38)]
  assert.equal(hitAt(notes, 36, 1.2, sixteenths), 0)
  assert.equal(hitAt(notes, 36, 2.05, sixteenths), -1)
  assert.equal(hitAt(notes, 36, 2.2, sixteenths), 1)
})

test('filling a row replaces only that row', () => {
  const out = fillRow([n(0.3, 36), n(0, 38)], 36, 4, { every: 0.5, accent: 2 })
  assert.equal(out.length, 9)
  assert.deepEqual(out.slice(1, 3).map(x => x.velocity), [0.8, 0.5])
  assert.equal(fillRow(out, 36, 4).length, 1)
})

const project: Project = {
  offscreen: 1, length_seconds: 30,
  patterns: [{ id: 'beat', name: 'Beat', beats: 4, notes: [n(0, 36), n(3, 38)] }],
  tracks: [
    { id: 'drums', source: { type: 'drums', placements: [{ id: 'a', pattern: 'beat', beat: 0, beats: 4 }, { id: 'b', pattern: 'beat', beat: 6, beats: 10, offset: 1 }] } },
    { id: 'group', children: [{ id: 'bass', source: { type: 'synth', placements: [] } }] },
  ],
}

test('the library finds every use and says what a pattern is for', () => {
  assert.deepEqual(uses(project, 'beat').map(u => u.placement.id), ['a', 'b'])
  assert.equal(kindOf(project, 'beat'), 'drums')
})

test('places go from the track into a repeated, cut pattern and back', () => {
  const pattern = project.patterns![0], b = project.tracks[0].source!.placements![1]
  assert.equal(insidePattern(6, b, pattern), 1)
  assert.equal(insidePattern(9.5, b, pattern), 0.5)
  assert.equal(insidePattern(16, b, pattern), undefined)
  assert.equal(onTrack(0.5, b, pattern), 9.5)
  assert.equal(onTrack(3, { id: 'x', pattern: 'beat', beats: 2 }, pattern), undefined)
})

test('edits name free ids and their real addresses', () => {
  const made = create(project, 'Beat', 8, { track: 'group/bass', layer: project.tracks[1].children![0], beat: 4 })
  assert.equal(made.pattern, 'beat-2')
  assert.deepEqual(made.ops[1], { op: 'add', to: 'group/bass/source/placements', item: { id: 'beat-2', pattern: 'beat-2', beat: 4, beats: 8 } })
  const own = makeOwn(project, uses(project, 'beat')[1])
  assert.deepEqual(own.ops[1], { op: 'set', at: 'drums/source/placements/b/pattern', value: 'beat-2' })
  assert.equal(place(project.patterns![0], 'drums', project.tracks[0], 20).placement, 'beat')
  assert.deepEqual(discard(project, project.patterns![0]).ops.map(o => o.op), ['remove', 'remove', 'remove'])
})

test('a longer pattern can repeat, and only placements of one round follow, up to the next one', () => {
  const { ops } = resize(project, project.patterns![0], 8, true)
  assert.deepEqual((ops[1] as unknown as { value: Note[] }).value.map(x => x.beat), [0, 3, 4, 7])
  assert.deepEqual(ops.slice(2), [{ op: 'set', at: 'drums/source/placements/a/beats', value: 6 }])
})

test('recording keeps the timing over several passes, and cuts a held note at the end', () => {
  const r = new Recorder(4)
  r.press('a', 60, 0.7, 3.5, 3.5); r.release('a', 4.9)
  r.press('s', 36, 0.9, 0.123, 4.123, true)
  r.press('d', 62, 0.9, 1, 5)
  assert.deepEqual(r.finish(6).map(x => [x.beat, x.beats]), [[3.5, 0.5], [0.123, 0.25], [1, 1]])
})

test('the small picture shows repeats and cuts, and never leaves its box', () => {
  const pattern = { id: 'p', beats: 4, notes: [n(0, 60, { beats: 2 }), n(3, 64, { beats: 9 })] }, box = { x: 10, y: 5, width: 100, height: 20 }
  const bars = barsOf(pattern, box, { offset: 1, beats: 10 })
  assert.deepEqual(bars.map(b => Math.round(b.x)), [10, 30, 40, 70, 80])
  assert.equal(barsOf(pattern, box, { offset: 1, beats: 10, drums: true }).length, 4)
  for (const b of bars) assert.ok(b.x >= 10 && b.x + b.width <= 110 && b.y >= 5 && b.y + b.height <= 25)
})

test('hits move by rows, and the group stops at the first and last row', () => {
  const rows = rowsOf([{ id: 'a', key: 36 }, { id: 'b', key: 42 }, { id: 'c', key: 38 }], [])
  assert.deepEqual(moveHits([n(0, 36), n(1, 42), n(2, 38)], set(0, 1), { beats: 0.5, rows: 5 }, rows, 4).notes.map(x => [x.beat, x.pitch]), [[0.5, 42], [1.5, 38], [2, 38]])
})
