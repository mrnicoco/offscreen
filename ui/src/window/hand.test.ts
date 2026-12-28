import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Hand } from '../core/server.ts'
import { Collector, keyOf, Notches } from './hand.ts'

const wait = (ms: number) => new Promise(done => setTimeout(done, ms))

test('the hand is sent in few messages, and nothing that counts is lost', async () => {
  const sent: Hand[] = [], c = new Collector(h => sent.push(h))
  c.whole()
  await wait(10)
  assert.deepEqual(sent, [{ seen: 0, whole: true }])
  for (let x = 0; x < 100; ++x) c.do({ do: 'move', x, y: 0, keys: 0 })
  c.do({ do: 'down', x: 99, y: 0, button: 0, keys: 0 })
  c.do({ do: 'move', x: 120, y: 0, keys: 0 })
  c.saw(4)
  assert.equal(sent.length, 1)
  await wait(80)
  assert.deepEqual(sent[1], { seen: 4, events: [{ do: 'move', x: 99, y: 0, keys: 0 }, { do: 'down', x: 99, y: 0, button: 0, keys: 0 }, { do: 'move', x: 120, y: 0, keys: 0 }] })
  await wait(1050)
  assert.equal(sent.length, 3)  // the button is still held
  c.stop()
  assert.deepEqual(sent.at(-1), { over: true })
})

test('a trackpad adds up to notches', () => {
  const n = new Notches()
  assert.equal(n.take({ deltaX: 0, deltaY: 40, deltaMode: 0 }), undefined)
  assert.deepEqual(n.take({ deltaX: 0, deltaY: 40, deltaMode: 0 }), { across: 0, down: 1 })
})

test('keys', () => {
  const none = { shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }
  assert.deepEqual(keyOf({ ...none, key: 'É', code: 'Digit2', shiftKey: true }), { key: 'É', keys: 0 })
  assert.deepEqual(keyOf({ ...none, key: 'z', code: 'KeyW', metaKey: true }), { key: 'z', keys: 2 })
  assert.deepEqual(keyOf({ ...none, key: 'ArrowUp', code: 'ArrowUp', shiftKey: true }), { key: 'ArrowUp', keys: 1 })
  assert.equal(keyOf({ ...none, key: 'Shift', code: 'ShiftLeft', shiftKey: true }), undefined)
})
