// Starts the program against a small server that behaves like Offscreen: it logs in, asks for a preview and a bake,
// turns a knob in the window, and survives a crash and a cut line. Usage: node server_test.mjs <program> <test plugins>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { WebSocketServer } = createRequire(new URL('../../server/package.json', import.meta.url))('ws')
const [program, plugins] = process.argv.slice(2)
const tone = '0FF5C4EE000000000000000000000001', key = 'a'.repeat(32), files = new Map(), parts = []
let refresh = 'r0', renewed = 0, challenge = '', socket, refuseOnce = true
const heard = [], waiting = []
const sha = (x, as) => createHash('sha256').update(x).digest(as)

const http = createServer(async (req, res) => {
  const at = new URL(req.url, url), chunks = []
  for await (const c of req) chunks.push(c)
  const body = Buffer.concat(chunks), send = (status, j) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(Buffer.isBuffer(j) ? j : JSON.stringify(j)) }
  if (at.pathname === '/.well-known/oauth-authorization-server') return send(200, {})
  if (at.pathname === '/oauth/register') { assert.match(JSON.parse(body).redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/connected$/); return send(201, { client_id: 'pc' }) }
  if (at.pathname === '/oauth/token') {
    const f = new URLSearchParams(String(body))
    if (f.get('grant_type') === 'authorization_code') { assert.equal(f.get('code'), 'c&1'); assert.equal(sha(f.get('code_verifier'), 'base64url'), challenge) }
    else if (f.get('refresh_token') !== refresh) return send(400, { error: 'invalid_grant' })
    refresh = `r${++renewed}`
    return send(200, { access_token: 'good', refresh_token: refresh })
  }
  if (req.headers.authorization !== 'Bearer good') return send(401, {})
  if (req.method === 'PUT') {
    if (refuseOnce) { refuseOnce = false; return send(503, {}) }  // it tries again
    const from = Number(at.searchParams.get('from') ?? 0), old = files.get(at.pathname) ?? Buffer.alloc(0)
    if (old.length && !at.searchParams.has('size')) return send(200, {})  // it is there already
    assert.equal(old.length, from)
    if (at.searchParams.has('size')) parts.push(body.length)
    files.set(at.pathname, Buffer.concat([old, body]))
    return send(201, {})
  }
  const f = files.get(at.pathname.replace('/files/', '/api/projects/'))
  return f ? send(200, f) : send(404, {})
})
await new Promise(done => http.listen(0, '127.0.0.1', done))
const url = `http://127.0.0.1:${http.address().port}`
const take = m => { const i = waiting.findIndex(w => w.type === m.type); if (i >= 0) waiting.splice(i, 1)[0].done(m); else heard.push(m) }
new WebSocketServer({ server: http, path: '/plugins', verifyClient: ({ req }) => req.headers.authorization === 'Bearer good' }).on('connection', s => {
  socket = s
  s.on('message', (d, isBinary) => {
    if (!isBinary && String(d) === 'ping') return s.send('pong')
    if (!isBinary) return take(JSON.parse(d))
    const n = d.readUInt32LE(0)
    take({ ...JSON.parse(d.subarray(4, 4 + n)), sound: d.subarray(4 + n) })
  })
})
const next = type => new Promise((done, fail) => {
  const i = heard.findIndex(m => m.type === type)
  if (i >= 0) return done(heard.splice(i, 1)[0])
  const timer = setTimeout(() => fail(new Error(`no "${type}" came. Heard: ${JSON.stringify(heard.map(m => ({ ...m, sound: undefined }))).slice(0, 2000)}`)), 20e3)
  waiting.push({ type, done: m => { clearTimeout(timer); done(m) } })
})
const say = j => socket.send(JSON.stringify(j))

const folder = await mkdtemp(join(tmpdir(), 'offscreen-plugins-'))
let child
const start = () => {
  child = spawn(program, ['connect', url], { env: { ...process.env, OFFSCREEN_PLUGINS_DATA: folder, OFFSCREEN_PLUGINS_PATH: plugins, OFFSCREEN_PLUGINS_BROWSER: 'none' }, stdio: ['ignore', 'pipe', 'inherit'] })
  child.stdout.on('data', async d => {
    process.stdout.write(d)
    const login = /open (http\S+)/.exec(d)?.[1]
    if (!login) return
    const q = new URL(login).searchParams
    challenge = q.get('code_challenge')
    assert.equal((await fetch(`${q.get('redirect_uri')}?code=c%261&state=wrong`)).status, 404)
    assert.match(await (await fetch(`${q.get('redirect_uri')}?code=c%261&state=${q.get('state')}`)).text(), /is connected/)
  })
}
const sample = (m, i) => m.sound.readFloatLE(8 * i)

try {
  start()
  const hello = await next('hello')
  assert.equal(hello.protocol, 1)
  const { plugins: list } = await next('ready'), scans = heard.filter(m => m.type === 'scanning')
  // The last one comes twice if the line opens at that moment.
  if (scans.length) assert.ok(scans.at(-1).done === scans.at(-1).of && scans.at(-1).name === '' && scans.every((m, i) => (m.done < m.of) === (m.name !== '') && m.done >= (scans[i - 1]?.done ?? 0)))
  assert.ok(list.some(p => p.plugin === tone && p.instrument) && list.some(p => p.name === 'mda Piano'))
  say({ do: 'describe', plugin: tone })
  assert.equal((await next('described')).parameters[0].name, 'Level')

  // A preview in the middle, then the bake.
  const job = (parameters = {}, state) => ({ seconds: 60, ends: 55, tempo: [[0, 120]], channel: 1, take: 1, chain: [{ plugin: tone, parameters, ...(state ? { state } : {}) }], notes: [[0.5, 54, 54, 60, 0.5]] })
  const layer = 'strings/source'
  say({ do: 'job', layer, project: 'film', key, job: job() })
  let asked = performance.now()
  say({ do: 'render', layer, ref: 7, from: 480000, to: 528000 })
  let m = await next('piece')
  console.log(`first sound after ${Math.round(performance.now() - asked)} ms`)
  assert.deepEqual([m.ref, m.from, m.frames], [7, 480000, 9600])
  assert.ok(Math.abs(sample(m, 0) - 0.5) < 1e-4)
  for (let i = 1; i < 5; ++i) assert.equal((await next('piece')).from, 480000 + 9600 * i)
  asked = performance.now()
  say({ do: 'bake', layer })
  say({ do: 'job', layer, project: 'film', key, job: job() })  // the same again changes nothing
  assert.deepEqual(await next('baked'), { type: 'baked', layer, project: 'film', key })
  const wav = files.get(`/api/projects/film/baked/${key}.wav`)
  console.log(`baked and sent ${(wav.length / 1e6).toFixed(1)} MB after ${Math.round(performance.now() - asked)} ms`)
  assert.equal(wav.readUInt32LE(4), wav.length - 8)
  assert.equal(wav.readUInt32LE(40), wav.length - 44)
  assert.ok(wav.length > 55 * 384000 && wav.length < 59 * 384000)
  assert.ok(parts.length === Math.ceil(wav.length / 2 ** 23) && parts.slice(0, -1).every(p => p === 2 ** 23))
  assert.equal(wav.readFloatLE(44 + 8 * 23999), 0)
  assert.ok(Math.abs(wav.readFloatLE(44 + 8 * 24000) - 0.5) < 1e-4)

  // The window of the test plugin turns the level to 0.25.
  say({ do: 'job', layer, project: 'film', key, job: job(), places: ['strings/source/synth'] })
  say({ do: 'window', layer, index: 0, open: true })
  m = await next('window')
  assert.deepEqual([m.open, m.at], [true, 'strings/source/synth'])
  m = await next('changed')
  assert.deepEqual([m.moved, m.holding, m.project, m.at], [{ 48: 0.25 }, false, 'film', 'strings/source/synth'])
  const preset = files.get(`/api/projects/film/${m.state}`)
  assert.equal(m.state, `plugins/${sha(preset, 'hex')}.vstpreset`)
  // Somebody elsewhere looks at the window, and clicks into it.
  const hand = h => say({ do: 'hand', layer, at: 'strings/source/synth', ...h })
  assert.equal(hello.shows, true)
  hand({ whole: true })
  let shown = await next('picture')
  assert.deepEqual([shown.whole, shown.at, shown.panes.length, shown.layer], [true, 'strings/source/synth', 1, layer])
  const { wide, high } = shown.panes[0]
  assert.ok(wide >= 300 && high >= 200 && shown.sound.length === shown.parts.reduce((n, p) => n + p.size, 0))
  assert.equal(shown.parts.reduce((n, p) => n + p.wide * p.high, 0), wide * high)
  console.log(`the window arrived with ${shown.sound.length} bytes`)
  hand({ seen: shown.n })
  if (process.platform !== 'win32') {
    asked = performance.now()
    hand({ events: [{ do: 'move', x: 200, y: 100, keys: 0 }, { do: 'down', x: 200, y: 100, button: 2, keys: 0 }] })
    const after = await next('picture')
    console.log(`the answer to a click after ${Math.round(performance.now() - asked)} ms`)
    assert.deepEqual([after.n, after.whole, after.panes.length], [shown.n + 1, false, 2])
    assert.ok(after.parts.filter(p => p.id === 1).every(p => p.wide * p.high < 20000))
    hand({ seen: after.n, events: [{ do: 'up', button: 2 }] })
    assert.equal((await next('picture')).panes.length, 1)
  }
  hand({ over: true })
  say({ do: 'render', layer, ref: 8, from: 480000, to: 489600 })  // the change is heard before the project has it
  assert.ok(Math.abs(sample(await next('piece'), 0) - 0.125) < 1e-4)
  say({ do: 'job', layer, project: 'film', key: 'c2'.repeat(16), job: job({}, m.state) })
  say({ do: 'window', layer, index: 0, open: false })  // while the new job is still loading
  assert.equal((await next('window')).open, false)
  say({ do: 'window', layer, index: 0, open: true })
  assert.equal((await next('window')).open, true)
  await next('changed')
  say({ do: 'job', layer, project: 'film', key, job: job(), again: true })  // the change was not taken, so the plugin goes back
  say({ do: 'render', layer, ref: 12, from: 480000, to: 489600 })
  assert.ok(Math.abs(sample(await next('piece'), 0) - 0.5) < 1e-4)
  say({ do: 'job', layer, project: 'film', key: 'c'.repeat(32), job: job({}, m.state) })
  say({ do: 'render', layer, ref: 9, from: 480000, to: 489600 })
  assert.ok(Math.abs(sample(await next('piece'), 0) - 0.125) < 1e-4)

  if (process.platform !== 'win32') {  // there, opening the window again counts as leaving it, and the plugin tells nothing of its new preset
    say({ do: 'window', layer, index: 0, open: true })
    const before = m.state
    m = await next('changed')
    assert.ok(m.state !== before && !m.holding && files.get(`/api/projects/film/${m.state}`))
    say({ do: 'job', layer, project: 'film', key: 'c1'.repeat(16), job: job({}, m.state) })
    say({ do: 'render', layer, ref: 13, from: 480000, to: 489600 })
    assert.ok(Math.abs(sample(await next('piece'), 0) - 0.375) < 1e-4)
  }

  // Another layer gets the settings from the server, and one that crashes harms nobody.
  files.set('/api/projects/film/plugins/other.vstpreset', preset)
  say({ do: 'job', layer: 'other', project: 'film', key: 'd'.repeat(32), job: job({}, 'plugins/other.vstpreset') })
  say({ do: 'render', layer: 'other', ref: 10, from: 480000, to: 489600 })
  assert.ok(Math.abs(sample(await next('piece'), 0) - 0.125) < 1e-4)
  say({ do: 'job', layer: 'bad', project: 'film', key: 'b'.repeat(32), job: job({ 7: [[0, 1]] }) })
  asked = performance.now()
  say({ do: 'bake', layer: 'bad', after: 1 })
  await next('problem')  // it tries once more
  assert.ok(performance.now() - asked > 1000)
  m = await next('problem')
  assert.deepEqual([m.layer, m.crashed], ['bad', true])
  say({ do: 'job', layer: 'bad', project: 'film', key: 'e'.repeat(32), job: { ...job(), chain: [{ plugin: 'F'.repeat(32) }] } })
  say({ do: 'bake', layer: 'bad' })
  assert.match((await next('problem')).message, /not installed/)
  say({ do: 'render', layer, ref: 11, from: 480000, to: 489600 })
  assert.equal((await next('piece')).ref, 11)

  socket.terminate()
  await next('hello')
  say({ do: 'job', layer, project: 'film', key, job: job() })
  say({ do: 'bake', layer })  // it is still there, so it is only sent again
  files.delete(`/api/projects/film/baked/${key}.wav`)
  await next('baked')
  child.kill()
  heard.length = 0
  start()  // and after a restart it needs no new login
  await next('hello')
  assert.ok(renewed >= 2)
  console.log('all good')
} finally { child?.kill(); http.closeAllConnections(); http.close(); await rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}) }
process.exit(0)
