import assert from 'node:assert/strict'
import { test } from 'node:test'
import { standingOf } from './pc.ts'

const on = { connection: 'open' as const, computer: true, searching: false, scan: null, bakes: [], baking: {} }
const bake = (key: string, state: 'ready' | 'old' | 'missing') => ({ path: `${key}/source`, key, state })

test('the marker says whether the studio PC is connected', () => {
  assert.deepEqual(standingOf(on), { is: 'on', says: 'Studio PC connected' })
  assert.deepEqual(standingOf({ ...on, computer: false }), { is: 'off', says: 'Studio PC not connected' })
  assert.deepEqual(standingOf({ ...on, computer: false, bakes: [bake('a', 'ready'), bake('b', 'old')] }), { is: 'off', says: 'Studio PC not connected', more: '1 sound waits' })
})

test('the marker does not repeat an old answer when nobody can know', () => {
  assert.equal(standingOf({ ...on, computer: null }).is, 'unknown')
  assert.equal(standingOf({ ...on, connection: 'lost' }).is, 'unknown')
})

test('the marker tells what the studio PC is doing', () => {
  assert.deepEqual(standingOf({ ...on, searching: true }), { is: 'busy', says: 'Searching for plugins' })
  assert.deepEqual(standingOf({ ...on, searching: true, scan: { done: 0, of: 0, name: '' } }), { is: 'busy', says: 'Searching for plugins' })
  assert.deepEqual(standingOf({ ...on, searching: true, scan: { done: 20, of: 80, name: 'Surge XT' } }), { is: 'busy', says: 'Checking plugin 21 of 80', share: 0.25 })
  assert.deepEqual(standingOf({ ...on, bakes: [bake('a', 'missing')], baking: { a: 0.5 } }), { is: 'busy', says: 'Studio PC records', share: 0.5 })
  assert.deepEqual(standingOf({ ...on, bakes: [bake('a', 'missing'), bake('b', 'old')], baking: { a: 0.5 } }), { is: 'busy', says: 'Studio PC records 2 sounds', share: 0.25 })
  // A recording that is ready does not count any more, even if its progress is still there.
  assert.deepEqual(standingOf({ ...on, bakes: [bake('a', 'ready')], baking: { a: 1 } }), { is: 'on', says: 'Studio PC connected' })
})
