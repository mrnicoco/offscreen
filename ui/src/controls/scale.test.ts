import assert from 'node:assert/strict'
import { test } from 'node:test'
import { format, fromKnob, parse, toKnob, wrap } from './scale.ts'

const specs = {
  level: { initial: 0, low: -120, high: 24, unit: 'dB' }, threshold: { initial: -20, low: -80, high: 0, unit: 'dB' },
  cutoff: { initial: 2000, low: 20, high: 20000, unit: 'Hz' }, pitch: { initial: 110, low: 0, high: 20000, unit: 'Hz' },
  decay: { initial: 0, low: 0, high: 600, unit: 's' }, attack: { initial: 5, low: 0.1, high: 1000, unit: 'ms' }, ratio: { initial: 4, low: 1, high: 100, unit: ':1' },
  pan: { initial: 0, low: -1, high: 1, unit: '' }, depth: { initial: 0, low: -1e6, high: 1e6, unit: '' }, depthOfLevel: { initial: 0, low: -144, high: 144, unit: 'dB', depth: true as const }, phase: { initial: 0, low: -1, high: 1, unit: 'turns' },
  direction: { initial: 0, low: -180, high: 180, unit: '°', round: true as const },
}

test('a knob goes from the lowest to the highest value and back', () => {
  for (const spec of Object.values(specs)) {
    assert.ok(Math.abs(toKnob(spec, spec.low)) < 1e-9 && Math.abs(toKnob(spec, spec.high) - 1) < 1e-9)
    let last = -Infinity
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const v = fromKnob(spec, p)
      assert.ok(v >= last && v >= spec.low && v <= spec.high, `${spec.unit} at ${p}`)
      assert.ok(Math.abs(toKnob(spec, v) - Math.min(p, 1)) < 1e-6)
      last = v
    }
  }
})

test('values are written with a unit that suits them', () => {
  assert.equal(format(specs.cutoff, 1500), '1.50 kHz')
  assert.equal(format(specs.decay, 0.035), '35 ms')
  assert.equal(format(specs.level, -6), '−6.0 dB')
  assert.equal(format(specs.level, -0.01), '0.0 dB')
  assert.equal(format(specs.pan, -0.25), '−25 %')
})

test('a direction goes round and is written with its side', () => {
  assert.equal(wrap(190), -170)
  assert.equal(wrap(-540), -180)
  assert.equal(format(specs.direction, 30), '30° left')
  assert.equal(format(specs.direction, -90), '90° right')
  assert.equal(format(specs.direction, 0), 'Front')
  assert.equal(format(specs.direction, 180), 'Behind')
  assert.equal(parse(specs.direction, '45 right'), -45)
  assert.equal(parse(specs.direction, 'behind'), 180)
})
test('typed values are understood, and kept in range', () => {
  assert.equal(parse(specs.cutoff, '1.5k'), 1500)
  assert.equal(parse(specs.decay, '35 ms'), 0.035)
  assert.equal(parse(specs.decay, '1,5'), 1.5)
  assert.equal(parse(specs.threshold, '−30 dB'), -30)
  assert.equal(parse(specs.pan, '-25 %'), -0.25)
  assert.equal(parse(specs.level, '99'), 24)
  assert.equal(parse(specs.level, 'loud'), undefined)
})
