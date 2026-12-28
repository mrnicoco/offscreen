import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test as check } from 'node:test'
import { apply, type Obj as ServerObj } from '../../../server/src/address.ts'
import { chain, layers, resolve, settingsOf } from './address.ts'
import { startOf } from './clock.ts'
import * as curve from './curve.ts'
import * as edits from './edits.ts'
import { curveAt, isMoved, reach, valueAt, type Point } from './evaluate.ts'
import type { Obj, Op } from './types.ts'

const engine = process.env.OFFSCREEN_ENGINE ?? join(import.meta.dirname, '../../../build/offscreen')
// These tests ask the real engine. Without it they are skipped on a developer's computer, and fail on GitHub.
const built = existsSync(engine)
if (!built && process.env.CI) throw new Error(`there is no engine at ${engine}`)
const test = (name: string, body: () => void) => check(name, { skip: built ? false : 'build the engine first' }, body)
const catalogue = built ? JSON.parse(execFileSync(engine, ['catalogue'], { encoding: 'utf8' })) : {}
const around = { catalogue }

const film = (): Obj => ({
  offscreen: 1, length_seconds: 8,
  master: { inserts: [{ type: 'limiter' }] },
  tracks: [
    { id: 'boom', start: 1, clips: [{ id: 'a', start: 1 }, { id: 'b', start: 4, offset: 0.5, layers: ['body'] }],
      children: [
        { id: 'body', source: { type: 'tone', hz: 45, decay_s: 1.5 },
          inserts: [{ type: 'compressor', listen_to: 'drums', threshold_db: { value: -22, modulators: [{ id: 'wobble', type: 'lfo', rate_hz: 3, depth: { value: 10, modulators: [{ type: 'lfo', rate_hz: 0.5, depth: 4 }] } }] } }] },
        { id: 'air', start: 0.05, source: { type: 'noise' }, level_db: { value: -14, modulators: [{ type: 'follow', track: 'drums', depth: -5 }] } },
      ],
      sends: [{ to: 'hall', level_db: -12 }] },
    { id: 'drums', source: { type: 'noise' }, sends: [{ to: 'hall' }] },
    { id: 'hall', kind: 'bus', inserts: [{ type: 'reverb' }] },
  ],
})
// Does the edit with the server's own code, and lets the engine check the result.
function edited(project: Obj, ops: Op[]): Obj {
  const copy = structuredClone(project)
  for (const op of ops) apply(copy as ServerObj, op as Parameters<typeof apply>[1])
  const folder = mkdtempSync(join(tmpdir(), 'offscreen-'))
  try { writeFileSync(join(folder, 'p.json'), JSON.stringify({ ...copy, length_seconds: 0.1 })); execFileSync(engine, ['render', join(folder, 'p.json'), join(folder, 'p.wav')], { stdio: 'pipe' }) }
  finally { rmSync(folder, { recursive: true }) }
  return copy
}

test('an address is found at any depth, with its range and unit', () => {
  const at = 'boom/body/compressor/threshold_db/wobble/depth/lfo/depth', found = resolve(film(), catalogue, at)!
  assert.equal(found.kind, 'setting')
  assert.deepEqual(found.trail.map(s => s.name), ['Boom', 'Body', 'Compressor', 'Threshold', 'Wobble', 'Depth', 'LFO', 'Depth'])
  assert.equal(found.layer, 'boom/body')
  assert.equal(found.spec!.unit, 'dB')
  assert.deepEqual(chain(found), ['boom/body/compressor/threshold_db', 'boom/body/compressor/threshold_db/wobble/depth', at])
  assert.equal(resolve(film(), catalogue, 'master/limiter/ceiling_db')!.value, undefined)  // a setting that the project leaves out
  assert.equal(resolve(film(), catalogue, 'boom/nothing'), undefined)
  assert.deepEqual(settingsOf(catalogue, resolve(film(), catalogue, 'boom/to-hall')!).map(s => s.at), ['boom/to-hall/level_db'])
})

test('a synth without oscillators has its standard one', () => {
  const project: Obj = { offscreen: 1, tracks: [{ id: 'keys', source: { type: 'synth' } }] }
  assert.equal(resolve(project, catalogue, 'keys/source/main/level_db')!.kind, 'setting')
})

test('the clock of a layer starts with its clip, and that of its track does not', () => {
  assert.equal(startOf(film(), 'boom/level_db', 6), 1)
  assert.equal(startOf(film(), 'boom/body/level_db', 0), 2)
  assert.equal(startOf(film(), 'boom/body/level_db', 6), 4.5)
  assert.equal(startOf(film(), 'boom/air/level_db', 6), 2.05)  // the second clip leaves it out
})

test('a setting moves as it does in the engine', () => {
  const nested = { id: 'slow', type: 'lfo', shape: 'triangle', rate_hz: 0.7, depth: 2.5 }
  const settings: { [name: string]: Obj } = {
    curve: { value: -20, curve: [[0.2, 0], [0.6, 12, 'smooth'], [1.1, -6, 'hold'], [1.5, 3]] },
    sine: { value: -20, modulators: [{ type: 'lfo', rate_hz: 3, depth: 8, phase: 0.2 }] },
    speeding: { value: -20, modulators: [{ type: 'lfo', shape: 'saw', rate_hz: { value: 2, curve: [[0, 0], [2, 5]], modulators: [nested] }, depth: { value: 5, modulators: [nested] } }] },
    drift: { value: -20, modulators: [{ type: 'lfo', shape: 'drift', seed: 7, rate_hz: 4, depth: 10 }] },
    steps: { value: -20, modulators: [{ type: 'lfo', shape: 'steps', seed: 3, rate_hz: 5, depth: 10 }] },
    envelope: { value: -30, modulators: [{ type: 'envelope', attack_s: 0.3, hold_s: 0.2, decay_s: 1.5, depth: 20 }] },
    clipped: { value: -110, modulators: [{ type: 'lfo', shape: 'square', rate_hz: 1, depth: 100 }] },
  }
  const folder = mkdtempSync(join(tmpdir(), 'offscreen-'))
  try {
    // A square wave of 0 Hz is a steady signal, so the sound that comes out is the level itself.
    for (const [name, level_db] of Object.entries(settings)) {
      const project = { offscreen: 1, length_seconds: 2, tracks: [{ id: 'x', level_db, source: { type: 'tone', wave: 'square', hz: 0, attack_s: 0 } }] }
      writeFileSync(join(folder, 'p.json'), JSON.stringify(project))
      execFileSync(engine, ['render', join(folder, 'p.json'), join(folder, 'p.wav')], { stdio: 'pipe' })
      const wav = readWav(join(folder, 'p.wav'))
      for (let t = 0.0125; t < 1.99; t += 0.0131) {
        const i = Math.round(t * 48000 / 16) * 16 + 15, heard = Math.abs(wav.at(i)), db = valueAt(level_db, catalogue.layer.level_db, (i + 1) / 48000, around)
        const expected = db <= -120 ? 0 : 10 ** (db / 20)
        const near = [-0.0007, 0.0007].map(d => { const x = valueAt(level_db, catalogue.layer.level_db, (i + 1) / 48000 + d, around); return 10 ** (x / 20) })
        const slack = 1e-3 * Math.max(1, expected) + Math.max(...near.map(n => Math.abs(n - expected)))
        assert.ok(Math.abs(heard / wav.unit - expected) <= slack, `${name} at ${t.toFixed(3)} s: ${heard / wav.unit} is heard, ${expected} is drawn`)
      }
    }
  } finally { rmSync(folder, { recursive: true }) }
})

function readWav(path: string) {
  const b = readFileSync(path)
  let p = 12, format = 0, bits = 0, channels = 0
  while (b.toString('latin1', p, p + 4) !== 'data') {
    if (b.toString('latin1', p, p + 4) === 'fmt ') format = b.readUInt16LE(p + 8), channels = b.readUInt16LE(p + 10), bits = b.readUInt16LE(p + 22)
    p += 8 + b.readUInt32LE(p + 4)
  }
  const bytes = bits / 8, start = p + 8
  const at = (frame: number) => { const o = start + frame * bytes * channels; return format === 3 || bits === 32 ? b.readFloatLE(o) : bits === 24 ? b.readIntLE(o, 3) / 2 ** 23 : b.readInt16LE(o) / 32768 }
  return { at, unit: 1 }
}

test('the arc of a knob covers all that moves it', () => {
  const [low, high] = reach(resolve(film(), catalogue, 'boom/body/compressor/threshold_db')!.value, catalogue.effects.compressor.threshold_db, catalogue)
  assert.deepEqual([low, high], [-36, -8])
})

test('points are added, moved between their neighbours, drawn and simplified', () => {
  const start: Point[] = [[0, 0, 'smooth'], [2, 10]]
  const { curve: three, index } = curve.add(start, 1, 3)
  assert.deepEqual(three, [[0, 0, 'smooth'], [1, 3, 'smooth'], [2, 10]])
  assert.deepEqual(curve.move(three, index, 5, 4)[index], [2, 4, 'smooth'])
  assert.deepEqual(curve.move(three, 0, -3, 1)[0], [0, 1, 'smooth'])
  const drawn = Array.from({ length: 200 }, (_, i): Point => [0.5 + i / 200, Math.sin(i / 200 * Math.PI) * 5])
  const line = curve.draw(start, drawn, 0.1)
  assert.ok(line.length < 20 && line[0][0] === 0 && line.at(-1)![0] === 2)
  for (const [t, v] of drawn) assert.ok(Math.abs(curveAt(line, t) - v) < 0.12)
  for (const shape of curve.shapes) { const made = shape.make(1, 3, 0, 1); assert.ok(made.every((p, i) => !i || p[0] >= made[i - 1][0]), shape.name) }
})

test('an LFO goes on any setting, also one that the project leaves out, and on the LFO itself', () => {
  let project = film()
  const at = 'boom/air/pan'
  const first = edits.addMovement(resolve(project, catalogue, at)!, 'lfo')
  project = edited(project, first.ops)
  const second = edits.addMovement(resolve(project, catalogue, `${first.at}/rate_hz`)!, 'random')
  project = edited(project, second.ops)
  const third = edits.addMovement(resolve(project, catalogue, `${second.at}/depth`)!, 'envelope')
  project = edited(project, [...third.ops, edits.setCurve(`${third.at}/depth`, [[0, 0], [2, 1]])])
  assert.equal(third.at, 'boom/air/pan/lfo/rate_hz/random/depth/envelope')
  assert.ok(isMoved(resolve(project, catalogue, `${third.at}/depth`)!.value))
})

test('effects are added before the last limiter, moved, and copied to another layer', () => {
  let project = film()
  const added = edits.addEffect(project, catalogue, 'master', 'equaliser')
  project = edited(project, added.ops)
  assert.deepEqual(((project.master as Obj).inserts as Obj[]).map(i => i.type), ['equaliser', 'limiter'])
  project = edited(project, edits.addEffect(project, catalogue, 'boom/body', 'echo').ops)
  project = edited(project, edits.moveEffect(project, catalogue, 'boom/body/echo', 'boom/body', 'compressor'))
  assert.equal(((resolve(project, catalogue, 'boom/body')!.value as Obj).inserts as Obj[])[0].type, 'echo')
  project = edited(project, edits.moveEffect(project, catalogue, 'boom/body/echo', 'boom/air', undefined, true))
  project = edited(project, edits.moveEffect(project, catalogue, 'boom/body/echo', 'boom/air'))
  assert.deepEqual(((resolve(project, catalogue, 'boom/air')!.value as Obj).inserts as Obj[]).map(i => i.id), ['echo', 'echo-2'])
  project = edited(project, edits.addEffect(project, catalogue, 'hall', 'reverb').ops)
})

test('a layer can send to a bus inside a group', () => {
  let project: Obj = { offscreen: 1, tracks: [{ id: 'sfx', kind: 'group', children: [{ id: 'hit', source: { type: 'noise' } }, { id: 'hall', kind: 'bus' }] }] }
  assert.ok(edits.sendTargets(project, 'sfx/hit').some(t => t.at === 'sfx/hall'))
  project = edited(project, edits.addSend(project, catalogue, 'sfx/hit', 'sfx/hall'))
  assert.equal(resolve(project, catalogue, 'sfx/hit/to-hall/level_db')!.trail.at(-2)!.name, 'Hall')
})

test('a removed layer takes along what names it', () => {
  let project = edited(film(), edits.removeLayer(film(), catalogue, 'drums'))
  assert.equal(resolve(project, catalogue, 'boom/air/level_db/follow'), undefined)
  project = edited(project, edits.removeLayer(project, catalogue, 'hall'))
  project = edited(project, edits.removeLayer(project, catalogue, 'boom/body'))
  assert.deepEqual(layers(project).map(l => l.at), ['boom', 'boom/air'])
})

test('layers are added and duplicated, and sends never go round in a circle', () => {
  let project = film()
  const deep = edits.addLayer(project, catalogue, 'boom/body', 'Süb layer', { source: { type: 'tone' } })
  assert.equal(deep.at, 'boom/body/sub-layer')
  project = edited(project, deep.ops)
  const twin = edits.duplicateLayer(project, catalogue, 'boom/body')
  project = edited(project, twin.ops)
  assert.deepEqual(layers(project).map(l => l.at).slice(0, 5), ['boom', 'boom/body', 'boom/body/sub-layer', twin.at, `${twin.at}/sub-layer`])
  assert.deepEqual(edits.sendTargets(project, 'hall').map(t => t.at), [])
  assert.deepEqual(edits.sendTargets(project, 'boom/air').map(t => t.at), ['hall'])  // it listens to the drums already
  assert.deepEqual(edits.listenTargets(project, 'drums').map(t => t.at), [])
  assert.deepEqual(edits.listenTargets(project, 'hall').map(t => t.at), ['boom', 'drums'])
  for (const t of edits.sendTargets(project, 'boom/air')) project = edited(project, edits.addSend(project, catalogue, 'boom/air', t.at))
  for (const t of edits.listenTargets(project, 'hall')) project = edited(project, edits.addMovement(resolve(project, catalogue, 'hall/level_db')!, 'follow', { track: t.at }).ops)
})
