import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Pattern } from '../core/types.ts'
import { bendOf, Recorder, withControls } from '../notes/recorder.ts'
import { writeTake } from '../notes/patterns.ts'
import { Buffer } from './buffer.js'
import { type Key, packetOf, wire } from './wire.ts'

const size = 128, frequency = 2 * Math.PI * 500 / 48000
const tone = (number: number) => new Float32Array(2 * size).map((_, i) => 0.5 * Math.sin(frequency * (number * size + (i >> 1))))

/** Plays through a network: `late(n)` milliseconds for each packet, or nothing if it is lost. `drift` is how much faster the PC runs. */
function through(seconds: number, late: (n: number) => number | undefined, { drift = 0, sound = (n: number): Float32Array | undefined => tone(n) } = {}) {
  const b = new Buffer(), blocks = Math.floor(seconds * 375), arrivals: { at: number; n: number }[] = [], out: number[] = [], ahead: number[] = []
  for (let n = 0; n < blocks; ++n) { const ms = late(n); if (ms !== undefined) arrivals.push({ at: n * size / (1 + drift) + ms * 48, n }) }
  arrivals.sort((a, c) => a.at - c.at)
  const left = new Float32Array(size), right = new Float32Array(size)
  for (let k = 0, next = 0; k < blocks; ++k) {
    for (; next < arrivals.length && arrivals[next]!.at <= k * size; ++next) b.push(arrivals[next]!.n, sound(arrivals[next]!.n))
    b.read(left, right)
    assert.deepEqual(left, right)
    out.push(...left); ahead.push(b.ahead)
  }
  let step = 0
  for (let i = 1; i < out.length; ++i) step = Math.max(step, Math.abs(out[i]! - out[i - 1]!))
  return { b, out, ahead, step }
}
const smooth = 0.5 * frequency * 1.6  // no step of a clean tone is larger
let seed = 1
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647

test('a steady line is heard exactly as it came, and hardly later', () => {
  const { b, out, step } = through(20, () => 0.3)
  assert.equal(b.holes, 0)
  assert.ok(b.usual / 48 < 5, `${b.usual / 48} ms`)
  assert.ok(step < smooth)
  const from = out.length - 1000, places = Array.from({ length: 600 }, (_, d) => Math.abs(out[from]! - 0.5 * Math.sin(frequency * (from - d))) + Math.abs(out[from + 20]! - 0.5 * Math.sin(frequency * (from + 20 - d))))
  assert.ok(Math.min(...places) < 1e-5)
})

test('an uneven line gets as much room as it needs, and gives it back', () => {
  seed = 1
  const { b, ahead } = through(60, n => 1 + (n < 7500 ? 12 * random() : 0.5 * random()))
  assert.ok(b.holes < 12, `${b.holes} holes`)
  const at = (s: number) => ahead[Math.floor(s * 375)]! / 48
  assert.ok(at(19) > 8 && at(19) < 22, `${at(19)} ms while it is uneven`)
  assert.ok(at(59) < 6, `${at(59)} ms afterwards`)
})

test('lost blocks make no clicks, and a long hole does not make the rest late', () => {
  const { b, step } = through(10, n => (n % 100 === 50 ? undefined : 1))
  assert.ok(step < 0.06, `${step}`); assert.equal(b.holes, 0)
  const hole = through(10, n => (n > 1000 && n < 1150 ? 400 - (n - 1000) * 8 / 3 : 1))
  assert.ok(hole.ahead.at(-1)! / 48 < 12, `${hole.ahead.at(-1)! / 48} ms`)
})

test('the clock of the PC may run a little faster or slower', () => {
  for (const drift of [2e-4, -2e-4]) {
    const { b, ahead } = through(90, () => 1, { drift })
    assert.ok(b.holes < 4, `${b.holes} holes at ${drift}`)
    assert.ok(ahead.at(-1)! / 48 < 8, `${ahead.at(-1)! / 48} ms at ${drift}`)
  }
})

test('the first sound after a rest keeps its attack', () => {
  const b = new Buffer(), left = new Float32Array(size), right = new Float32Array(size), out: number[] = []
  const play = (n: number, x?: number) => { b.push(n, x === undefined ? undefined : new Float32Array(2 * size).fill(x)); b.read(left, right); out.push(...left) }
  play(0); play(1); b.rest(); b.read(left, right)
  b.push(1)  // overtaken
  b.read(left, right); assert.equal(b.holes, 0)
  for (let n = 9; n < 14; ++n) play(n, 0.7)
  const first = out.findIndex(x => x > 0)
  assert.ok(Math.abs(out[first]! - 0.7) < 1e-6)
})

test('each packet repeats the keys before it', async () => {
  const sent: DataView[] = [], channel = { readyState: 'open', binaryType: '', send: (d: ArrayBuffer) => { sent.push(new DataView(d)) }, close() {} } as unknown as RTCDataChannel, heard: object[] = []
  const w = wire(channel, {} as MessagePort, n => heard.push(n))
  assert.deepEqual(heard, [{ open: true }])
  for (let i = 0; i < 30; ++i) w.play([0x90, i, 100])
  const keys = sent.filter(v => v.getUint8(0) === 1), last = keys.at(-1)!
  assert.deepEqual([last.getUint8(1), last.getUint32(4, true), last.getUint8(9), last.byteLength], [24, 6, 6, 8 + 96])
  await new Promise(done => setTimeout(done, 120))
  assert.equal(sent.filter(v => v.getUint8(0) === 1).length, 150)
  w.stop()
  const one: Key[] = [[0x80, 60, 0]]
  assert.deepEqual([...new Uint8Array(packetOf(one, 1))], [1, 1, 0, 0, 0, 0, 0, 0, 0x80, 60, 0, 0])
})

test('a recording keeps the pedal and the wheels', () => {
  assert.deepEqual([bendOf(0, 0), bendOf(0, 64), bendOf(127, 127)], [0, 0.5, 1])
  const r = new Recorder(4)
  r.press('midi 60', 60, 0.8, 1, 1); r.release('midi 60', 1.5)
  r.control('cc64', 1, 3.5); r.control('cc64', 0, 0.5); r.control('cc64', 1, 1); r.control('cc1', 0.4, 2)
  const pattern: Pattern = { id: 'p', beats: 4, controls: [{ id: 'cc1', points: [[0, 1]] }, { id: 'cc11', points: [[0, 0.7]] }] }
  const controls = withControls(pattern.controls, r.moved, 4)
  assert.deepEqual(controls.map(c => c.id), ['cc11', 'cc64', 'cc1'])
  assert.deepEqual(controls[1]!.points.slice(0, 3), [[0, 0], [0.5, 0], [1, 1]])  // the last pass
  assert.equal(controls[1]!.points.at(-1)![1], 0)                                // and the pedal never stays down for ever
  assert.ok(controls[1]!.points.at(-1)![0] < 4)
  assert.deepEqual(controls[2]!.points, [[2, 0.4]])
  assert.deepEqual(writeTake(pattern, r.taken, controls, 'Recorded 1 note').ops.map(o => 'at' in o && o.at), ['patterns/p/notes', 'patterns/p/controls'])
})
