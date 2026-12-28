import assert from 'node:assert/strict'
import { test } from 'node:test'
import { current, families, hueOf, palette, pastel, solid } from './colour.ts'

test('a colour keeps its hue in both themes', () => {
  for (const { colour } of palette) {
    const hue = hueOf(colour)[1].toFixed(1)
    for (const theme of ['light', 'dark'] as const) for (const made of [pastel(colour, false, theme), solid(colour, theme)]) assert.ok(made.endsWith(` ${hue})`), `${made} of ${colour}`)
  }
})
test('a grey stays grey, and what is no colour is shown as one', () => {
  assert.ok(hueOf('#808080')[0] < 0.001)
  assert.equal(pastel('nothing', false, 'light'), pastel(families.bus, false, 'light'))
})
test('the groups of older projects get the colour of their family', () => {
  assert.equal(current('#2457D6'), families.sound)
  assert.equal(current('#54647c'), families.score)
  assert.equal(current('#a3392c'), '#a3392c')
})
