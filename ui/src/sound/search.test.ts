import assert from 'node:assert/strict'
import { test } from 'node:test'
import { searchTitle } from './search.ts'

test('a search for plugins tells how far it is', () => {
  assert.equal(searchTitle({ searching: false, scan: { done: 2, of: 2, name: '' } }), undefined)
  assert.equal(searchTitle({ searching: true, scan: null }), 'Still searching for plugins')
  assert.equal(searchTitle({ searching: true, scan: { done: 11, of: 87, name: 'Surge XT' } }), 'Checking plugin 12 of 87: Surge XT')
})
