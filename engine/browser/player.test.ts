// Plays in a real browser and compares what comes out with the engine. Run after wasm/build.sh, with Playwright:
// OFFSCREEN_ENGINE=../../build/offscreen node --test
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { join, normalize } from 'node:path'
import { after, before, test } from 'node:test'
import type { Player } from './player.ts'
import { Engine } from '../wasm/engine.ts'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = join(import.meta.dirname, '../..')
const project = JSON.parse(await readFile(join(root, 'engine/examples/patterns.json'), 'utf8'))
const page = `<!doctype html><script type="module">
  import { Player } from '/engine/browser/player.ts'
  // Everything that goes to the headphones is also written down.
  const connect = AudioNode.prototype.connect
  window.record = []
  const recorder = 'registerProcessor("recorder", class extends AudioWorkletProcessor { process([i]) { this.port.postMessage([currentTime, i[0] ? Float32Array.from(i[0]) : new Float32Array(128)]); return true } })'
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to === this.context.destination) {
      const c = this.context
      c.taps ??= c.audioWorklet.addModule('data:text/javascript,' + encodeURIComponent(recorder)).then(() => { const n = new AudioWorkletNode(c, 'recorder'); n.port.onmessage = e => record.push(e.data); connect.call(n, to); return n })
      c.taps.then(n => connect.call(this, n))
    }
    return connect.call(this, to, ...rest)
  }
  window.log = []
  window.player = new Player('/files/', { playing: on => log.push(on ? 'plays' : 'rests'), ended: () => log.push('ended'), mistake: m => log.push(m) })
</script>`

// Two seconds of a tone for the sampler, as 16-bit mono.
function tone(hz: number): Buffer {
  const n = 96000, b = Buffer.alloc(44 + 2 * n)
  b.write('RIFF', 0); b.writeUInt32LE(36 + 2 * n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(2 * n, 40)
  for (let i = 0; i < n; ++i) b.writeInt16LE(Math.round(10000 * Math.sin(2 * Math.PI * hz * i / 48000)), 44 + 2 * i)
  return b
}
const library: Record<string, Buffer> = { '/library/test/a2.wav': tone(110), '/library/test/a3.wav': tone(220), '/library/test/a4.wav': tone(440) }, fetched: string[] = []

const types: Record<string, string> = { js: 'text/javascript', ts: 'text/javascript', wasm: 'application/wasm' }
const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url!, 'http://x').pathname)
  if (path === '/') return res.setHeader('content-type', 'text/html').end(page)
  if (path.startsWith('/library/')) { fetched.push(path.slice(14)); return library[path] ? res.end(library[path]) : res.writeHead(404).end() }
  try {
    const file = await readFile(join(root, path)), type = path.split('.').at(-1)!
    res.setHeader('content-type', types[type] ?? 'application/octet-stream').end(type === 'ts' ? stripTypeScriptTypes(String(file)) : file)
  } catch { res.writeHead(404).end() }
})
let browser: any, tab: any
type Page = { player: Player; log: string[]; record: [number, Float32Array][] }
const run = (job: (w: Page, x: any) => unknown, x?: unknown) => tab.evaluate(`(${job})(window, ${JSON.stringify(x)})`)
const wait = (ms: number) => new Promise(done => setTimeout(done, ms))

before(async () => {
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
  tab = await browser.newPage()
  tab.on('console', (m: any) => console.log(m.text())); tab.on('pageerror', (e: any) => console.log(e.message))
  await tab.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`)
  await tab.waitForFunction('window.player')
  await run((w, p) => w.player.load(p), project)
})
after(async () => { await browser?.close(); server.close() })

// The loudest that the meter of a layer shows in the next half second.
async function loudest(at: string) {
  let peak = -200
  for (let i = 0; i < 20; ++i) { await wait(25); peak = Math.max(peak, (await run((w, at) => w.player.peak(at), at)) ?? -200) }
  return peak
}
const recorded = async (): Promise<number[]> => run(w => w.record.flatMap(([, x]) => Array.from(x)))

test('what is heard is what the engine calculates, without a gap', async () => {
  await run(w => { w.player.seek(6); w.player.play() })
  await wait(3500)
  assert.ok((await loudest('drums')) > -40)
  const now: number = await run(w => w.player.now())
  assert.ok(now > 9 && now < 10.1, `${now}`)
  await run(w => w.player.pause())
  const sound = await recorded(), engine = await Engine.start()
  engine.ask({ do: 'load', project, seconds: 6 })
  const want = engine.sound({ do: 'render', frames: 3 * 48000 }).sound, left = want.filter((_, i) => i % 2 === 0)
  // The first 10 ms fade in. The place where they fit is close to the first sound.
  const first = sound.findIndex(x => x !== 0)
  let best = Infinity
  for (let shift = first - 300; shift < first + 300; ++shift) {
    let worst = 0
    for (let i = 500; i < left.length && worst < best; ++i) worst = Math.max(worst, Math.abs((sound[shift + i] ?? 0) - left[i]))
    best = Math.min(best, worst)
  }
  assert.ok(best < 0.001, `${best}`)
  assert.deepEqual(await run(w => w.log.splice(0)), ['plays', 'rests'])
})

test('loops, knobs, solo and mistakes', async () => {
  await run(w => { w.player.loop({ from: 6, to: 6.5 }); w.player.seek(6); w.player.play() })
  const seen: number[] = []
  for (let i = 0; i < 15; ++i) { await wait(100); seen.push(await run(w => w.player.now())) }
  assert.ok(seen.every(t => t >= 6 && t <= 6.5) && seen.filter((t, i) => t < seen[i - 1]).length >= 2, seen.join(' '))
  const loud = await loudest('bass')
  await run(w => w.player.try([{ op: 'set', at: 'bass/level_db', value: -40 }]))
  await wait(900)
  const quiet = await loudest('bass')
  assert.ok(loud - quiet > 15, `${loud} then ${quiet}`)
  await run(w => { w.player.try([]); w.player.listen({ solo: ['bass'] }) })
  await wait(900)
  assert.ok((await loudest('bass')) - quiet > 15)
  assert.ok((await loudest('drums')) < -90)
  await run((w, p) => { w.player.listen({}); w.player.load({ ...p, tracks: [...p.tracks, { id: 'x', source: { type: 'nothing' } }] }) }, project)
  await wait(500)
  assert.match((await run(w => w.log.splice(0))).join(), /nothing/)
  assert.ok((await run(w => w.player.now())) <= 6.5)
  await run((w, p) => { w.player.load(p); w.player.loop(null); w.player.seek(w.player.now()); w.player.seek(p.length_seconds - 0.3) }, project)
  await wait(1200)
  assert.deepEqual(await run(w => w.log.splice(0)), ['rests', 'ended'])
})

test('headphones can be put on while it plays', async () => {
  const placed = { offscreen: 1, length_seconds: 8, tracks: [{ id: 'tone', source: { type: 'tone', hz: 2000 }, level_db: -12, azimuth_deg: 90, width_deg: 0 }] }
  const loud = async () => {  // the recorder keeps the left ear
    await run(w => { w.record.length = 0 }); await wait(300)
    return Math.max(...(await recorded()).map(Math.abs))
  }
  await run((w, p) => { w.player.load(p); w.player.seek(0); w.player.play() }, placed)
  await wait(500)
  const stereo = await loud()
  await run(w => w.player.headphones(true))
  await wait(800)
  const near = await loud()
  await run((w, p) => w.player.load({ ...p, tracks: [{ ...p.tracks[0], azimuth_deg: -90 }] }), placed)
  await wait(800)
  const far = await loud()
  assert.ok(near > 2 * far && Math.abs(near - stereo) > 0.01, `${stereo}, ${near}, ${far}`)
  await run((w, p) => { w.player.headphones(false); w.player.pause(); w.player.load(p) }, project)
  assert.deepEqual(await run(w => w.log.splice(0)), ['plays', 'rests'])
})

test('single keys and waveforms', async () => {
  const wave = await run(w => w.player.waveform('bass'))
  assert.equal(wave.rate, 100)
  assert.ok(Math.max(...wave.peaks) > 0.05)
  await run(w => { w.record.length = 0; w.player.strike('bass', 40) })
  await wait(700)
  assert.ok((await recorded()).some(x => Math.abs(x) > 0.05))
  await assert.rejects(run(w => w.player.waveform('nobody')), /no layer/)
})

test('a plugin layer is heard before its bake is finished', async () => {
  const plugin = { offscreen: 1, length_seconds: 4, tracks: [{ id: 'keys', source: { type: 'plugin', plugins: [{ id: 'piano', plugin: '0123456789ABCDEF0123456789ABCDEF' }], notes: [{ start: 0, length: 3, pitch: 60 }] } }] }
  await run((w, p) => {
    w.player.load(p); w.player.seek(0); w.player.play()
    w.player.piece('keys/source', 0, 96000, Float32Array.from({ length: 192000 }, (_, i) => Math.sin(i / 40) / 2))
  }, plugin)
  await wait(600)  // what was calculated before is heard first
  assert.ok((await loudest('keys')) > -7)
  await run(w => { w.player.dropPieces('keys/source'); w.player.seek(0.5) })
  await wait(600)
  assert.ok((await loudest('keys')) < -90)
  await run(w => w.player.pause())
  assert.deepEqual(await run(w => w.log.splice(0)), ['plays', 'rests'])
})

test('a sampler only fetches the recordings that its notes play', async () => {
  const zones = [33, 45, 57, 69].map((root, i) => ({ id: `a${i + 1}`, file: `library/test/a${i + 1}.wav`, root, keys: [root - 6, root + 5] })), notes = [{ start: 0, length: 1.5, pitch: 57 }]
  const sampled = { offscreen: 1, length_seconds: 3, tracks: [{ id: 'keys', source: { type: 'sampler', groups: [{ id: 'all', zones }], notes } }] }
  await run((w, p) => { w.player.load(p); w.player.seek(0); w.player.play() }, sampled)
  await wait(600)
  assert.ok((await loudest('keys')) > -20)
  assert.deepEqual(fetched.splice(0), ['a3.wav'])
  await run((w, p) => { w.player.pause(); w.record.length = 0; w.player.strike('keys', 71) }, sampled)
  await wait(700)
  assert.ok((await recorded()).some(x => Math.abs(x) > 0.05))
  assert.deepEqual(fetched.splice(0), ['a4.wav'])
  assert.ok(Math.max(...(await run(w => w.player.waveform('keys'))).peaks) > 0.05)
  assert.deepEqual(fetched.splice(0), [])  // the browser still has it
  assert.deepEqual(await run(w => w.log.splice(0)), ['plays', 'rests'])
  await run((w, p) => w.player.load(p), { ...sampled, tracks: [{ id: 'keys', source: { ...sampled.tracks[0].source, notes: [{ start: 0, length: 1, pitch: 33 }] } }] })
  await wait(400)
  assert.match((await run(w => w.log.splice(0))).join(), /a1.wav/)  // which the server doesn't have
})

test('a part of the film is written as a file here', async () => {
  const instrument = { offscreen: 1, length_seconds: 4, tracks: [{ id: 'keys', source: { type: 'sampler', notes: [{ beat: 0, pitch: 'A3', beats: 4 }], groups: [{ id: 'all', zones: [{ id: 'a3', file: 'library/test/a3.wav', root: 'A3' }] }] } }] }
  await run((w, p) => w.player.load(p), instrument)
  const { size, head, peak, told } = await run(async w => {
    const told: number[] = [], { file, measured } = await w.player.write({ from: 0.5, to: 1.5 }, n => told.push(n)), bytes = new Uint8Array(await file.arrayBuffer())
    return { size: file.size, head: String.fromCharCode(...bytes.slice(0, 4)), peak: measured.peak, told }
  })
  assert.deepEqual([size, head, told.at(-1)], [44 + 48000 * 6, 'RIFF', 1])
  assert.ok(peak > -20 && peak < -6, `${peak}`)
  assert.match(await run(w => w.player.write({ from: 2, to: 1 }).catch(e => e.message)), /nothing to write/)
  await run((w, p) => w.player.load(p), project)
})

test('a part of the film sounds the same after another version of it', async () => {
  const louder = structuredClone(project); louder.tracks[1].level_db = -3
  const [a, b, again]: number[][] = await run(async (_, [a, b]) => {
    const worker = new Worker('/engine/browser/worker.ts', { type: 'module' }), out = []
    worker.postMessage({ do: 'start', files: `${location.origin}/files/` })
    for (const [ref, version] of [a, b, a].entries()) {
      worker.postMessage({ do: 'load', project: version, headphones: false })
      worker.postMessage({ do: 'part', ref, from: 4, to: 7 })
      out.push(await new Promise((done, failed) => { worker.onmessage = ({ data }) => (data.sound ? done(Array.from(data.sound)) : failed(new Error(data.mistake))) }))
    }
    worker.terminate()
    return out
  }, [project, louder])
  assert.equal(a!.length, 2 * 3 * 48000)
  const apart = (x: number[], y: number[]) => x.reduce((most, v, i) => Math.max(most, Math.abs(v - y[i]!)), 0)
  assert.ok(apart(a!, b!) > 0.01)
  assert.ok(apart(a!, again!) < 1e-4, `${apart(a!, again!)} apart`)
  const engine = await Engine.start()
  engine.ask({ do: 'load', project: louder }); engine.ask({ do: 'seek', seconds: 4 }); engine.ask({ do: 'seek', seconds: 4 })
  assert.ok(apart(b!, Array.from(engine.sound({ do: 'render', frames: 3 * 48000 }).sound)) < 1e-4)
})

test('a part of the film has the recordings of its instruments', async () => {
  const instrument = { offscreen: 1, length_seconds: 4, tracks: [{ id: 'keys', source: { type: 'sampler', notes: [{ start: 0, pitch: 'A3', length: 3 }], groups: [{ id: 'all', zones: [{ id: 'a3', file: 'library/test/a3.wav', root: 'A3' }] }] } }] }
  const peak: number = await run(async (_, project) => {
    const worker = new Worker('/engine/browser/worker.ts', { type: 'module' })
    worker.postMessage({ do: 'start', files: `${location.origin}/files/` })
    worker.postMessage({ do: 'load', project, headphones: false })
    worker.postMessage({ do: 'part', ref: 1, from: 0.5, to: 1.5 })
    const sound: Float32Array = await new Promise((done, failed) => { worker.onmessage = ({ data }) => (data.sound ? done(data.sound) : failed(new Error(data.mistake))) })
    worker.terminate()
    return sound.reduce((most, x) => Math.max(most, Math.abs(x)), 0)
  }, instrument)
  assert.ok(peak > 0.1, `${peak}`)
})
