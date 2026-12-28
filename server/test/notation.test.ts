import assert from 'node:assert/strict'
import { test } from 'node:test'
import { barOf, pitchOf, readNotes, writeNotes } from '../src/notation.ts'

test('voices become notes, and come back the same', () => {
  const { notes, beats } = readNotes(['A3:1@.55 D4:2.5 r:.5 | [D4 F4 A4]:4@1 |', 'r:4 | D2:4/3 Bb1 c#2 |'], 4)
  assert.equal(beats, 8)
  assert.deepEqual(notes.slice(0, 2), [{ beat: 0, beats: 1, pitch: 57, velocity: 0.55 }, { beat: 1, beats: 2.5, pitch: 62, velocity: 0.55 }])
  assert.deepEqual(notes.slice(2).map(n => [n.beat, n.pitch]), [[4, 38], [4, 62], [4, 65], [4, 69], [5.3333, 34], [6.6667, 37]])
  const again = readNotes(writeNotes(notes, 4), 4)
  assert.equal(again.notes.length, notes.length)
  for (const [i, n] of notes.entries()) for (const k of ['beat', 'beats', 'pitch', 'velocity']) assert.ok(Math.abs(Number(n[k]) - Number(again.notes[i][k])) < 2e-3, `${k} of note ${i}`)
})

test('mistakes in counting and writing are explained', () => {
  assert.throws(() => readNotes(['C4:1 D4:2 | E4:4 |'], 4), /voice 1, at beat 3: "\|" is not at the end of a bar of 4 beats. This bar has 3/)
  assert.throws(() => readNotes(['C4', 'H4'], 4), /voice 2, at beat 0: "H4" is not a pitch/)
  assert.throws(() => readNotes(['C4:x'], 4), /not a length/)
  assert.throws(() => readNotes(['C4:1/0'], 4), /not a length/)
  assert.throws(() => readNotes(['C4@2'], 4), /not a velocity/)
  assert.throws(() => readNotes(['[C4 D4'], 4), /is not a note/)
  assert.throws(() => readNotes(['[]:1'], 4), /holds no note/)
})

test('pads have names, and bars follow the time signature', () => {
  const pads = { kick: 36, snare: 38 }
  const { notes } = readNotes(['kick:1.5 [kick snare]:1.5@.9 |'], barOf([{ beat: 0, beats: 6, unit: 8 }]), pads)
  assert.deepEqual(notes.map(n => n.pitch), [36, 36, 38])
  assert.deepEqual(writeNotes(notes, 3, pads), ['kick:1.5 [kick snare]@.9 |'])
  assert.deepEqual([pitchOf('C4'), pitchOf('Bb-1'), pitchOf('60.5'), pitchOf('C-2'), pitchOf('G#9'), barOf(undefined)], [60, 10, 60.5, undefined, undefined, 4])
})
