import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isOlder, renewal } from './program.ts'

test('only a PC with an older program is told to get the latest', () => {
  const latest = '2026-12-28 845ef69'
  assert.equal(isOlder(latest, latest), false)
  assert.equal(isOlder('2026-12-28 cd06115', latest), true)
  assert.equal(isOlder('', latest), true)
  assert.equal(isOlder('2026-12-29 0123456', latest), false)  // the site is still on its way
  for (const has of [null, 'own build']) assert.equal(isOlder(has, latest), false)
  assert.equal(isOlder('', null), false)
})

test('only a PC that can update itself is asked to', () => {
  const old = '2026-12-27 cd06115', latest = '2026-12-28 845ef69', none = { state: 'none', version: '' } as const
  assert.deepEqual(renewal(latest, latest, none), {})
  assert.equal(renewal(old, latest, null).ask, undefined)
  assert.equal(renewal(old, latest, none).ask, true)
  assert.equal(renewal(old, latest, { state: 'loading', version: latest }).ask, undefined)
  assert.equal(renewal(old, null, { state: 'ready', version: latest }).ask, true)
})
