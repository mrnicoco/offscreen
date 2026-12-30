import assert from 'node:assert/strict'
import test from 'node:test'
import { objects, type Obj } from '../sound/types.ts'
import { vsco } from '../../../server/src/instruments/free.ts'
import { boxOf, boxesOf, firstLoop, peaksOf, pulled, shown, under, written } from './zones.ts'

const group: Obj = { id: 'long', zones: [{ id: 'c3', file: 'a.wav', root: 48, keys: [40, 50], velocities: [0, 0.5] }, { id: 'g3', file: 'b.wav', keys: ['F3', 'A3'] }, { id: 'all', file: 'c.wav' }] }

test('a zone is a box, whatever it leaves out', () => {
  assert.deepEqual(boxesOf(group), [{ id: 'c3', low: 40, high: 50, soft: 0, loud: 0.5, root: 48 }, { id: 'g3', low: 53, high: 57, soft: 0, loud: 1, root: 53 }, { id: 'all', low: 0, high: 127, soft: 0, loud: 1, root: 60 }])
  assert.deepEqual(under(boxesOf(group), 45, 0.4).map(b => b.id), ['all', 'c3'])
  assert.deepEqual(shown(boxesOf(group)), [21, 108])
})

test('a box that moves takes its root along, and stops at the end of the map', () => {
  const was = [boxOf(objects(group.zones)[0]!)]
  assert.deepEqual(written('cello/source/long', was, pulled(was, 'body', 100, 0.2)), [
    { op: 'set', at: 'cello/source/long/c3/keys', value: [117, 127] }, { op: 'set', at: 'cello/source/long/c3/root', value: 125 }, { op: 'set', at: 'cello/source/long/c3/velocities', value: [0.2, 0.7] }])
  assert.deepEqual(written('x', was, pulled(was, 'high', 3, 0.9)), [{ op: 'set', at: 'x/c3/keys', value: [40, 53] }])
  assert.equal(pulled(was, 'low', 99, 0)[0]!.low, 50)
  assert.ok(pulled(was, 'soft', 0, 1)[0]!.soft < 0.5)
  // The root was the lowest key, so it is written before that key moves away.
  const g = [boxOf(objects(group.zones)[1]!)]
  assert.deepEqual(written('x', g, pulled(g, 'low', -5, 0)), [{ op: 'set', at: 'x/g3/keys', value: [48, 57] }, { op: 'set', at: 'x/g3/root', value: 53 }])
  assert.deepEqual(written('x', g, g), [])
})

test('a first loop joins two places that are alike', () => {
  const rate = 48000, sound = Float32Array.from({ length: rate }, (_, i) => Math.sin(2 * Math.PI * 220 * i / rate)), { from, to, crossfade } = firstLoop(sound, rate), turns = (to - from) * 220 / rate
  assert.ok(Math.abs(turns - Math.round(turns)) < 0.01, `${turns} turns`)
  assert.ok(crossfade > 0 && crossfade <= from && crossfade <= to - from)
  assert.deepEqual([...peaksOf(Float32Array.of(0.5, -1, 0.25, 0), 2)], [1, 0.25])
})

test('the orchestra has names that can be read', () => {
  assert.deepEqual(['SViolinVib-Quiet', 'CelloEns-KS', 'TrumpetHarmonMuteSus', 'OrganQuietPedal', 'OrganLoud', 'TubularBells', 'FluteSusNV', 'UprightPiano', 'ContrabassSusVB'].map(vsco),
    ['Solo violin, vibrato, quiet', 'Cellos, every way to play', 'Trumpet, harmon mute, sustained', 'Organ pedals, quiet', 'Organ, loud', 'Tubular bells', 'Flute, sustained without vibrato', 'Upright piano', 'Double basses, sustained with vibrato'])
})
