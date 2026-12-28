import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matching, type MenuItem } from './matching.ts'
import { readAs, typedAs } from './reads.ts'
import { format, parse } from './scale.ts'

test('a plugin setting reads as the plugin writes it', () => {
  const cutoff = ['20.0 Hz', '112 Hz', '632 Hz', '3.56 kHz', '20.0 kHz'], level = ['-24.0 dB', '-12.0 dB', '0.0 dB', '12.0 dB', '24.0 dB'], wave = ['Sine', 'Saw', 'Square'], odd = ['-inf dB', '-24 dB', '-12 dB', '-5 dB', '0 dB']
  assert.equal(readAs(cutoff, undefined, 0.5), '632 Hz')
  assert.equal(readAs(cutoff, undefined, 0.6), '1.26 kHz')
  assert.equal(readAs(level, undefined, 0.6), '4.8 dB')
  assert.equal(readAs(wave, 2, 0.5), 'Saw')
  assert.equal(readAs(odd, undefined, 0.25), '-24 dB')
  assert.equal(readAs(odd, undefined, 0.3), undefined)  // nobody knows how it goes in between
  assert.ok(Math.abs(typedAs(cutoff, undefined, '1.262 kHz')! - 0.6) < 0.001)
  assert.equal(typedAs(level, undefined, '−12'), 0.25)
  assert.equal(typedAs(wave, 2, 'square'), 1)
  const spec = { initial: 0, low: 0, high: 1, unit: '', reads: level }
  assert.equal(format(spec, 1), '24.0 dB')
  assert.equal(parse(spec, '99 dB'), 1)
  assert.equal(parse(spec, '75 %'), 0.75)
  assert.equal(format({ ...spec, reads: odd }, 0.3), '30 %')
})

test('a long menu is searched by its labels, hints and titles', () => {
  const run = () => {}, items: MenuItem[] = [{ title: 'Filter' }, { label: 'Cutoff', run }, { label: 'Drive', run }, '-', { title: 'Amp' }, { label: 'Attack', run, hint: 'ms' }]
  assert.deepEqual(matching(items, 'filt cut'), [items[0], items[1]])
  assert.deepEqual(matching(items, 'ms'), [items[4], items[5]])
  assert.equal(matching(items, ' '), items)
})
