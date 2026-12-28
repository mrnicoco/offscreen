import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Catalogue, Project } from '../core/types.ts'
import { index, search } from './things.ts'

const example = (name: string) => JSON.parse(readFileSync(new URL(`../../../engine/examples/${name}.json`, import.meta.url), 'utf8')) as Project
const engine = new URL('../../../build/offscreen', import.meta.url).pathname, built = existsSync(engine)
const catalogue = (built ? JSON.parse(execFileSync(engine, ['catalogue'], { encoding: 'utf8' })) : {}) as Catalogue
const calls = [{ name: 'New track: Drums', words: 'add create' }, { name: 'Export the sound' }]
const film = index(example('orbit-ring'), catalogue, calls), first = (q: string) => search(film, q)[0]!

test('layers, settings and actions are found by any of their words', { skip: !built }, () => {
  assert.deepEqual(first('ring breaks').deed, { do: 'show', at: { layer: 'break', setting: null } })
  assert.equal(first('new drums').name, 'New track: Drums')
  assert.equal(first('ring volume').name, 'Level')
  assert.ok(search(film, '').some(t => t.moves))
  assert.equal(search(film, 'zzz').length, 0)
})
test('a number sets the setting', { skip: !built }, () => {
  const t = first('ring level -9')
  assert.ok(t.deed.do === 'edit')
  assert.deepEqual(t.deed.ops, [{ op: 'set', at: 'break/level_db', value: -9 }])
  const k = search(film, 'impact compressor threshold to -30 dB')[0]!
  assert.ok(k.deed.do === 'edit' && k.deed.ops[0]!.op === 'set' && k.deed.ops[0]!.at.endsWith('threshold_db') && k.deed.ops[0]!.value === -30)
  const tempo = first('tempo 96')
  assert.ok(tempo.deed.do === 'edit' && tempo.deed.label === 'Tempo 96 bpm')
  assert.deepEqual(first('0:03').deed, { do: 'seek', seconds: 3 })
})
test('effects and movements are added by name', { skip: !built }, () => {
  const reverb = first('add reverb to ring')
  assert.ok(reverb.deed.do === 'edit' && reverb.deed.ops[0]!.op === 'add' && reverb.deed.ops[0]!.to === 'break/inserts', JSON.stringify(reverb))
  const lfo = first('lfo on ring level')
  assert.ok(lfo.deed.do === 'edit' && lfo.deed.ops[0]!.op === 'add' && lfo.deed.ops[0]!.to === 'break/level_db/modulators', JSON.stringify(lfo))
  assert.deepEqual(first('automate ring level').deed, { do: 'automate', at: 'break/level_db' })
  assert.equal(first('mute ring').name, 'Mute The ring breaks')
})
