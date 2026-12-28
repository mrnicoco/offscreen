// The page for the car, with the real server and the real engine. Only the ears and the voice of the browser are played by
// the test. Run after wasm/build.sh and after building the interface, with Playwright:
// OFFSCREEN_ENGINE=../../build/offscreen node --test car.test.ts
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { read } from '../../server/src/address.ts'
import { Meter } from '../../server/src/loudness.ts'
import { serve } from '../../server/src/main.ts'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = join(import.meta.dirname, '../..'), engine = process.env.OFFSCREEN_ENGINE ?? join(root, 'build/offscreen')
let folder: string, server: Awaited<ReturnType<typeof serve>>, browser: any, tab: any
const mistakes: string[] = []

const stand = `
  window.spoken = []; window.played = []; window.order = []
  class Ears { start() { window.ears = this; order.push('mic open') } stop() { setTimeout(() => { order.push('mic closed'); this.onend() }) } abort() { this.stop() }
    say(words) { this.onresult({ results: [[{ transcript: words }]] }); this.stop() } }
  window.SpeechRecognition = window.webkitSpeechRecognition = Ears
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
  Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [], cancel() {}, speak(u) { if (u.text) { spoken.push(u.text); order.push('voice') } setTimeout(() => u.onend?.()) } } })
  const Line = WebSocket; window.WebSocket = class extends Line { constructor(...a) { super(...a); window.line = this } }
  const make = URL.createObjectURL
  URL.createObjectURL = blob => { if (blob.type === 'audio/wav') blob.arrayBuffer().then(b => played.push(Array.from(new Uint8Array(b)))); return make.call(URL, blob) }
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () { this.playbackRate = 8; order.push('sound'); return play.call(this) }`

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'offscreen-car-'))
  server = await serve({ engine, data: folder, host: '127.0.0.1', port: 0 })
  await server.projects.create('beat', JSON.parse(await readFile(join(root, 'engine/examples/patterns.json'), 'utf8')))
  browser = await chromium.launch()
  tab = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  tab.on('pageerror', (e: Error) => mistakes.push(e.message))
  await tab.addInitScript(stand)
  await tab.goto(`${server.url}/car`)
})
after(async () => { await browser?.close(); await server?.close(); await rm(folder, { recursive: true, force: true }) })

const picture = async (name: string) => { if (process.env.PICTURES) await tab.screenshot({ path: join(process.env.PICTURES, `${name}.png`) }) }
const ready = () => tab.waitForSelector('[data-phase=ready]', { timeout: 20_000 })
async function say(words: string) {
  await tab.evaluate('spoken.length = played.length = order.length = 0')
  await tab.tap('.talk'); await tab.waitForSelector('[data-phase=hearing]')
  await tab.evaluate((w: string) => (window as any).ears.say(w), words)
  await tab.waitForFunction('order.includes("mic closed")'); await ready()
  return tab.evaluate('({ spoken, order, sizes: played.map(p => p.length) })') as Promise<{ spoken: string[]; order: string[]; sizes: number[] }>
}
const bass = async () => read((await server.projects.get('beat')).data, 'bass/level_db')
const loudness = async (n: number) => {
  const b = Buffer.from(await tab.evaluate((n: number) => (window as any).played[n], n)), meter = new Meter()
  for (let at = 44; at < b.length; at += 6) meter.add(b.readIntLE(at, 3) / 8388608, b.readIntLE(at + 3, 3) / 8388608)
  return meter.result().loudness!
}

test('opens a project and plays the part that was asked for', async () => {
  await tab.waitForSelector('text=Tester le son'); await picture('choose')
  await tab.tap('button:has-text("0:18")'); await ready(); await picture('ready')
  const r = await say('joue de 4 à 8 secondes')
  assert.deepEqual(r.sizes, [44 + 4 * 48000 * 6])
  assert.deepEqual(r.order, ['mic open', 'mic closed', 'sound'], 'the microphone is closed before anything is played')
})

test('a change is told and compared, both equally loud, and can be taken back', async () => {
  const r = await say('monte la basse de six décibels')
  assert.equal(await bass(), -6)
  assert.deepEqual(r.spoken.slice(1), ['Avant.', 'Après.'])
  assert.match(r.spoken[0]!, /6 décibels de plus/)
  assert.deepEqual(r.order, ['mic open', 'mic closed', 'voice', 'voice', 'sound', 'voice', 'sound'])
  const [a, b] = [await loudness(0), await loudness(1)]
  assert.ok(Math.abs(a - b) < 0.05, `${a} and ${b} LUFS`)
  const p = await server.projects.get('beat')
  assert.match(p.edits.at(-1)!.label, /^En voiture : .*\+6 dB$/)
  await picture('changed')
  assert.match((await say('annule')).spoken[0]!, /^Annulé/)
  assert.equal(await bass(), -12)
  assert.match((await say('annule')).spoken[0]!, /rien à annuler/)
})

test('a note lands in the project, and free speech without Claude is explained', async () => {
  await say('note que la fin est trop longue')
  const notes = (await server.projects.get('beat')).data.comments as { text: string; at_seconds: number }[]
  assert.deepEqual(notes.map(n => [n.text, n.at_seconds]), [['la fin est trop longue', 4]])
  assert.match((await say('rends la fin plus inquiétante')).spoken[0]!, /pas encore relié/)
})

test('the page finds the server again after a tunnel', async () => {
  await tab.evaluate('line.close()')
  await tab.waitForSelector('text=Hors ligne')
  const p = await server.projects.get('beat')
  await p.edit('somebody', 'Quieter', [{ op: 'set', at: 'bass/level_db', value: -20 }])
  await tab.waitForSelector('text=En ligne')
  await say('monte la basse de deux décibels')
  assert.equal(await bass(), -18)
})

test('speaking stops the playback', async () => {
  await tab.evaluate('HTMLMediaElement.prototype.play = (p => function () { const r = p.call(this); this.playbackRate = 1; return r })(HTMLMediaElement.prototype.play)')
  await tab.tap('.talk'); await tab.evaluate('ears.say("joue de 0 à 15 secondes")')
  await tab.waitForSelector('[data-phase=playing]'); await picture('playing')
  await tab.tap('.talk'); await tab.waitForSelector('[data-phase=hearing]'); await picture('hearing')
  await tab.evaluate('ears.say("stop")'); await ready()
  assert.deepEqual(mistakes, [])
})

test('the test of the sound notices a car that sounds like a telephone', async () => {
  const car = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  car.on('pageerror', (e: Error) => mistakes.push(e.message))
  // The microphone of this phone hears what the page plays, but nothing above 4 kHz.
  await car.addInitScript(`
    let ear
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () { if (ear && !this.heard) { this.heard = true; ear.context.createMediaElementSource(this).connect(ear) } return play.call(this) }
    navigator.mediaDevices.getUserMedia = async () => {
      const c = new AudioContext(), to = c.createMediaStreamDestination(), noise = c.createBufferSource(), quiet = new GainNode(c, { gain: 0.001 })
      noise.buffer = c.createBuffer(1, 2 * c.sampleRate, c.sampleRate); noise.buffer.getChannelData(0).forEach((_, i, x) => { x[i] = Math.random() * 2 - 1 }); noise.loop = true; noise.start(); noise.connect(quiet).connect(to)
      let last = to
      for (let i = 0; i < 6; ++i) { const f = new BiquadFilterNode(c, { type: 'lowpass', frequency: 4000 }); f.connect(last); last = f }
      ear = last
      return to.stream
    }`)
  await car.goto(`${server.url}/car`)
  const tap = (words: string) => car.tap(`button:has-text("${words}")`)
  await tap('Tester le son'); await tap('Commencer'); await tap('Oui'); await tap('Oui, net'); await tap('Ouvrir le micro')
  await tap('étouffées'); await tap('C’est revenu')
  const result: string = await car.textContent('pre')
  assert.match(result, /0.5 kHz oui, 2 kHz oui, 3.5 kHz oui, 6 kHz non, 9 kHz non, 12 kHz non/)
  assert.match(result, /aucun aigu capté/)
  if (process.env.PICTURES) await car.screenshot({ path: join(process.env.PICTURES, 'result.png') })
  assert.deepEqual(mistakes, [])
  await car.close()
})
