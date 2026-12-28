import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bandDb, compressed, filterDb, hzToX, xToHz } from './responses.ts'

const near = (a: number, b: number, by = 0.1) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`)

test('filters pass one side and fall by their slope on the other', () => {
  near(filterDb('lowpass', 50, 2000, 0.3), 0)
  near(filterDb('highpass', 15000, 100, 0.3), 0)
  near(filterDb('highpass', 50, 800, 0.3) - filterDb('highpass', 25, 800, 0.3), 12, 0.3)
  near(filterDb('lowpass', 800, 100, 0.3, 24), 2 * filterDb('lowpass', 800, 100, 0.3), 1e-9)
  near(filterDb('bandpass', 1300, 1300, 0.7), 0)
})
test('the bands of an equaliser reach their gain in the right place', () => {
  for (const gain_db of [-12, 9]) {
    near(bandDb({ shape: 'bell', hz: 1000, gain_db, q: 1.4 }, 1000), gain_db)
    near(bandDb({ shape: 'bell', hz: 1000, gain_db, q: 1.4 }, 20), 0)
    near(bandDb({ shape: 'low_shelf', hz: 500, gain_db, q: 0.8 }, 20), gain_db)
    near(bandDb({ shape: 'low_shelf', hz: 500, gain_db, q: 0.8 }, 18000), 0)
    near(bandDb({ shape: 'high_shelf', hz: 2000, gain_db, q: 0.8 }, 20000), gain_db)
    near(bandDb({ shape: 'high_shelf', hz: 2000, gain_db, q: 0.8 }, 30), 0)
  }
})
test('a compressor follows its ratio above the threshold', () => {
  assert.equal(compressed(-40, -20, 4, 6), -40)
  assert.equal(compressed(0, -20, 4, 6), -15)
  near(compressed(-20, -20, 4, 6), -20.5625, 1e-9)
})
test('frequencies sit on a line in equal ratios', () => { near(xToHz(hzToX(440)), 440); assert.equal(hzToX(20), 0) })
