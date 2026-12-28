import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cutsOf, difference, evenly, find, light, type Measured, patchAt, signalsOf } from './measure.ts'

const wide = 160, high = 90
const picture = (seed: number, x = 0, y = 0) => {
  const out = new Uint8Array(wide * high)
  for (let j = 0; j < high; ++j) for (let i = 0; i < wide; ++i) out[j * wide + i] = 120 + 50 * Math.sin(i / (7 + seed) + seed) * Math.cos(j / (5 + seed))
  for (let j = -4; j <= 4; ++j) for (let i = -4; i <= 4; ++i) out[(Math.round(y) + j) * wide + Math.round(x) + i] = (i * j) % 3 ? 250 : 20
  return out
}

test('cuts are found where the whole picture changes, not where something moves', () => {
  let before: Uint8Array | undefined
  const all: Measured[] = Array.from({ length: 120 }, (_, i) => {
    const grey = picture(i < 50 ? 1 : i < 90 ? 2 : 3, 20 + i, 40), change = before ? difference(before, grey) : 0
    before = grey
    return { at: i / 24, change, light: light(grey) }
  })
  assert.deepEqual(cutsOf(all).map(c => Math.round(c.to * 24)), [50, 90])
  const { motion, brightness } = signalsOf(all, cutsOf(all), 5)
  assert.equal(motion.length, 61)
  assert.ok(Math.max(...motion) <= 1 && Math.max(...brightness) < 0.6)
})

test('a point is followed over a picture', () => {
  let x = 30, y = 40, patch = patchAt(picture(1, x, y), wide, high, x, y, 8)
  for (let i = 1; i <= 20; ++i) {
    const found = find(picture(1, 30 + i * 4, 40 + i), wide, high, patch, x, y, 12)
    x = found.x; y = found.y
    assert.ok(found.off < 0.15)
  }
  assert.ok(Math.abs(x - 110) <= 1 && Math.abs(y - 60) <= 1, `${x} ${y}`)
})

test('values are spread evenly', () => {
  assert.deepEqual(evenly([{ at: 0, value: 0 }, { at: 1, value: 1 }], 1, 0.25), [0, 0.25, 0.5, 0.75, 1])
})
