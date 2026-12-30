import assert from 'node:assert/strict'
import { test } from 'node:test'
import jpeg from 'jpeg-js'
import { Ear, type Note } from '../src/hearing.ts'
import { WindowPicture } from '../src/window.ts'

const rate = 48000
type Sound = (t: number) => number
const tone = (hz: number, sizes: number[]): Sound => t => sizes.reduce((sum, a, k) => sum + a * Math.sin(2 * Math.PI * hz * (k + 1) * t + k * k), 0)
const key = (n: number) => 440 * 2 ** ((n - 69) / 12)
const sum = (...all: Sound[]): Sound => t => all.reduce((x, f) => x + f(t), 0)
const during = (from: number, to: number, rise: number, f: Sound): Sound => t => t < from || t >= to ? 0 : Math.min(1, (t - from) / rise, (to - t) / 0.02) * f(t)
function analyse(f: Sound, seconds = 2, notes: Note[] = [], from = 0) {
  const ear = new Ear({ analysis: true, spectrogram: false, title: '' }, from, seconds * rate, notes)
  for (let i = 0; i < seconds * rate; ++i) { const x = f(i / rate); ear.add(x, x) }
  return ear.result().analysis!
}
const saw = Array.from({ length: 16 }, (_, k) => 0.2 / (k + 1))

test('pitch and harmonics are right to 0.1 % and 0.5 dB, also when the fundamental is weak', () => {
  const tuba = [0.01, 0.1, 0.2, 0.18, 0.1, 0.06, 0.03, 0.02]  // the fundamental is 26 dB below the third harmonic
  for (const [hz, sizes] of [[58.27, tuba], [41.2, saw], [440, [0.5]], [220, saw.map((a, k) => k % 2 ? 0 : a)], [1500, saw.slice(0, 12)]] as const) {
    const a = analyse(tone(hz, [...sizes]))
    assert.ok(Math.abs(a.fundamental_hz! / hz - 1) < 0.001, `${hz}: ${JSON.stringify(a)}`)
    sizes.forEach((size, k) => {
      if (size) assert.ok(Math.abs(a.harmonics_db![k]! - 20 * Math.log10(size / sizes[0])) < 0.5, `${hz}, harmonic ${k + 1}: ${a.harmonics_db![k]}`)
      else assert.equal(a.harmonics_db![k], null)
    })
    const power = sizes.reduce((n, x) => n + x * x, 0), centre = sizes.reduce((n, x, k) => n + x * x * hz * (k + 1), 0) / power
    assert.ok(Math.abs(a.brightness_hz! / centre - 1) < 0.03, `${hz}: ${a.brightness_hz} instead of ${centre}`)
  }
  assert.equal(analyse(tone(58.27, tuba)).note, 'A#1')
})

test('chords, noise and silence have no pitch', () => {
  for (const pitches of [[60, 64, 67], [60, 63, 67], [48, 55], [60, 65], [36, 43, 48], [64, 67, 72], [55, 60, 64], [43, 47, 50, 53]])
    for (const sizes of [saw, [0.2]]) {
      const a = analyse(sum(...pitches.map(p => tone(key(p), sizes.map(x => x / 2)))), 1)
      assert.deepEqual([a.fundamental_hz, a.note, a.harmonics_db], [null, null, null], `${pitches}`)
      assert.match(a.remark!, /chord/)
    }
  let seed = 1
  const noise = analyse(() => (seed = seed * 48271 % 2147483647) / 2147483647 - 0.5, 1)
  assert.equal(noise.fundamental_hz, null)
  assert.ok(noise.brightness_hz! > 11000 && noise.brightness_hz! < 13000)
  assert.equal(analyse(() => 0, 1).remark, 'it is silent')
  // An octave looks like one note, but the project knows better.
  assert.equal(analyse(sum(tone(key(36), saw), tone(key(48), saw)), 1, [[0, 1, 36], [0, 1, 48]]).fundamental_hz, null)
})

test('the note that sounds alone is chosen, and its attack is measured', () => {
  const chord = sum(during(1.7, 2.5, 0.01, tone(key(46), saw)), during(1.7, 2.5, 0.01, tone(key(50), saw)))
  const f = sum(during(0.5, 1.5, 0.1, tone(110, saw)), chord), notes: Note[] = [[10.5, 1, 45], [11.7, 0.8, 46], [11.7, 0.8, 50]]
  const a = analyse(f, 2.5, notes, 10)
  assert.deepEqual([a.analysed, a.note, a.written_note, a.cents_from_written], [{ from: 10.5, to: 11.5 }, 'A2', 'A2', 0])
  assert.ok(Math.abs(a.attack_ms! - 80) <= a.attack_precision_ms!, `${a.attack_ms}`)  // 10 to 90 % of 100 ms
  const alone = analyse(during(0.5, 1.5, 0.1, tone(110, saw)), 2)  // nobody wrote it down
  assert.ok(alone.written_note === null && Math.abs(alone.attack_ms! - 80) <= alone.attack_precision_ms!)
  const short = analyse(sum(...[0, 0.75, 1.5].map(at => during(at, at + 0.25, 0.02, tone(110, saw)))), 2)  // over before the half second ends
  assert.ok(short.note === 'A2' && Math.abs(short.attack_ms! - 16) <= short.attack_precision_ms!, JSON.stringify(short))
  assert.equal(analyse(tone(110, saw), 1, [[9, 3, 45]], 10).attack_ms, null)  // the render begins inside the note
  assert.equal(analyse(tone(220, saw), 1, [[0, 1, 45]]).cents_from_written, 1200)
})

test('the spectrum is a PNG file of 1600 x 900', () => {
  const ear = new Ear({ analysis: false, spectrogram: true, title: 'Thème - tuba' }, 3, rate / 2, [])
  for (let i = 0; i < rate / 2; ++i) ear.add(Math.sin(i / 10), 0)
  const { spectrogram, analysis } = ear.result(), file = Buffer.from(spectrogram!)
  assert.equal(analysis, undefined)
  assert.deepEqual([file.toString('latin1', 1, 4), file.readUInt32BE(16), file.readUInt32BE(20)], ['PNG', 1600, 900])
})

test('the window of a plugin is put together from its parts', () => {
  const part = (id: number, x: number, y: number, wide: number, high: number, grey: number) => {
    const { data } = jpeg.encode({ width: wide, height: high, data: new Uint8Array(wide * high * 4).fill(grey) }, 95)
    return { area: { id, x, y, wide, high, size: data.length }, data }
  }
  const window = { id: 1, x: 0, y: 0, wide: 64, high: 48 }, menu = { id: 2, x: 50, y: 40, wide: 32, high: 32 }, p = new WindowPicture()
  const add = (n: number, whole: boolean, panes: (typeof window)[], parts: ReturnType<typeof part>[]) => p.add({ n, whole, panes, parts: parts.map(x => x.area) }, Buffer.concat(parts.map(x => x.data)))
  assert.equal(add(4, false, [window], []), false)  // it needs the whole window first
  assert.equal(add(5, true, [window], [part(1, 0, 0, 64, 32, 40)]), true)
  assert.equal(p.complete, false)
  add(6, false, [window], [part(1, 0, 32, 64, 16, 200)])
  assert.equal(p.complete, true)
  add(7, false, [window, menu], [part(2, 0, 0, 32, 32, 120)])
  const made = p.file(), seen = jpeg.decode(made.data, { useTArray: true }), at = (x: number, y: number) => seen.data[(y * seen.width + x) * 4]
  assert.deepEqual([made.wide, made.high], [82, 72])
  assert.deepEqual(p.corner, { x: 0, y: 0 })
  for (const [x, y, grey] of [[10, 10, 40], [10, 44, 200], [70, 60, 120], [10, 65, 255]]) assert.ok(Math.abs(at(x, y) - grey) < 12, `${x}, ${y}: ${at(x, y)}`)
  assert.equal(add(9, false, [window], []), false)  // one is missing
})
