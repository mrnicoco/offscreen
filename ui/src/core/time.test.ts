import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Tempo } from './time.ts'

test('beats and seconds follow the changes of tempo', () => {
  const t = new Tempo({ tempo: [{ beat: 0, bpm: 60 }, { beat: 4, bpm: 120 }] })
  assert.equal(t.seconds(4), 4)
  assert.equal(t.seconds(6), 5)
  assert.equal(t.beats(5), 6)
  assert.equal(t.beats(2.5), 2.5)
  assert.equal(t.bpm(4), 120)
})

test('bars follow the time signatures', () => {
  const t = new Tempo({ signatures: [{ beat: 0, beats: 4, unit: 4 }, { beat: 8, beats: 7, unit: 8 }] })
  assert.equal(t.position(0), '1.1')
  assert.equal(t.position(5), '2.2')
  assert.equal(t.position(8), '3.1')
  assert.equal(t.position(8.5), '3.2')
  assert.equal(t.position(11.5), '4.1')
  assert.deepEqual(t.bar(12), { bar: 4, beat: 11.5, beats: 3.5, unit: 8 })
})

test('film time counts frames', () => {
  const t = new Tempo({ fps: 24 })
  assert.equal(t.code(12.5), '00:12:12')
  assert.equal(t.code(59.999), '01:00:00')
  assert.equal(t.code(3725), '1:02:05:00')
})

test('snapping goes to the nearest frame, beat or bar', () => {
  const t = new Tempo({ fps: 25, tempo: [{ beat: 0, bpm: 120 }] })
  assert.equal(t.snap(1.013, 'frame'), 1)
  assert.equal(t.snap(1.2, 1), 1)
  assert.equal(t.snap(1.3, 0.25), 1.25)
  assert.equal(t.snap(1.3, 'bar'), 2)
  assert.equal(t.snap(1.313, 'off'), 1.313)
})
