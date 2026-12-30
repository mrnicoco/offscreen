// Runs the Worker in Cloudflare's own runtime on this computer, with its database and its storage.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import jpeg from 'jpeg-js'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { WebSocket } from 'ws'

const root = join(import.meta.dirname, '../..'), password = 'correct horse battery'
let folder: string, url: string, worker: ChildProcess, cookie: string
type Obj = { [key: string]: any }

async function start(storage = 60e6) {
  const port = new URL(url).port
  worker = spawn(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--port', port, '--persist-to', folder, '--var', `OFFSCREEN_PASSWORD:${password}`, '--var', `OFFSCREEN_STORAGE:${storage}`, '--log-level', 'error', '--show-interactive-dev-session', 'false'],
    { cwd: root, detached: true, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
  for (let i = 0; i < 600; ++i) {
    if (await fetch(`${url}/health`).then(r => r.ok, () => false)) return
    await new Promise(done => setTimeout(done, 100))
  }
  throw new Error('the Worker did not start')
}
const stop = async () => { const ended = new Promise(done => worker.once('exit', done)); process.kill(-worker.pid!, 'SIGTERM'); await ended }

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'offscreen-cloudflare-'))
  const probe = createServer().listen(0, '127.0.0.1')
  await new Promise(done => probe.once('listening', done))
  url = `http://localhost:${(probe.address() as { port: number }).port}`
  await new Promise(done => probe.close(done))
  await start()
  const r = await fetch(`${url}/login`, { method: 'POST', body: new URLSearchParams({ password }), redirect: 'manual' })
  cookie = r.headers.get('set-cookie')!.split(';')[0]
})
after(async () => { await stop(); await rm(folder, { recursive: true, force: true }) })

const ask = (path: string, init: RequestInit = {}) => fetch(url + path, { ...init, headers: { cookie, ...init.headers } })
const json = async (path: string, init?: RequestInit) => { const r = await ask(path, init); return { status: r.status, ...(await r.json() as Obj) } as Obj }
const example = async (name: string) => JSON.parse(await readFile(join(root, `../engine/examples/${name}.json`), 'utf8')) as Obj
const create = async (id: string, project: Obj) => json('/api/projects', { method: 'POST', body: JSON.stringify({ id, project }) })

function tone(seconds: number): Uint8Array<ArrayBuffer> {  // 16-bit mono WAV
  const n = 48000 * seconds, b = Buffer.alloc(44 + 2 * n)
  b.write('RIFF', 0); b.writeUInt32LE(36 + 2 * n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(2 * n, 40)
  for (let i = 0; i < n; ++i) b.writeInt16LE(Math.round(10000 * Math.sin(i / 20)), 44 + 2 * i)
  return new Uint8Array(b)
}

test('nobody gets in without the password', async () => {
  assert.match(await (await fetch(url)).text(), /Log in to your studio/)
  for (const path of ['/api/projects', '/api/catalogue', '/index.html', '/files/beat/renders/a.wav']) assert.equal((await fetch(url + path)).status, 401, path)
  assert.equal((await fetch(`${url}/mcp`, { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await fetch(`${url}/login`, { method: 'POST', body: new URLSearchParams({ password: 'a wrong password' }) })).status, 403)
  const page = await ask('/')
  assert.match(await page.text(), /<title>Offscreen/)
  assert.deepEqual([page.headers.get('x-frame-options'), page.headers.get('x-offscreen-shows')], ['DENY', null])
  assert.equal((await json('/there/is/none.js')).status, 404)
})

test('a page and Claude edit the same project, and it is still there after a restart', async () => {
  assert.equal((await create('beat', await example('patterns'))).status, 201)
  assert.equal((await create('beat', await example('patterns'))).status, 400)
  const socket = new WebSocket(`${url.replace('http', 'ws')}/live?project=beat`, { headers: { cookie, origin: url } }), told: Obj[] = []
  socket.on('message', d => told.push(JSON.parse(String(d))))
  const until = async (what: () => unknown) => { for (let i = 0; i < 500 && !what(); ++i) await new Promise(d => setTimeout(d, 10)); assert.ok(what(), JSON.stringify(told).slice(0, 500)) }
  await until(() => told.some(m => m.type === 'project' && m.sound === 'browser'))
  socket.send(JSON.stringify({ do: 'edit', label: 'Louder', ops: [{ op: 'set', at: 'bass/level_db', value: -6 }], ref: 1 }))
  await until(() => told.some(m => m.type === 'done' && m.ref === 1))
  socket.send(JSON.stringify({ do: 'edit', label: 'Wrong', ops: [{ op: 'set', at: 'bass/pan', value: 9 }], ref: 2 }))
  await until(() => told.some(m => m.type === 'mistake' && /outside -1 to 1/.test(m.message)))

  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${await token()}` } } }))
  const call = async (name: string, args: Obj) => { const r = await client.callTool({ name, arguments: args }); return ((r.content as Obj[])[0].text as string) }
  assert.match(await call('edit_project', { project: 'beat', label: 'Echo', operations: [{ op: 'add', to: 'bass/inserts', item: { type: 'echo' } }] }), /2\. Echo/)
  await until(() => told.some(m => m.type === 'edit' && m.edit.label === 'Echo'))
  const heard = JSON.parse(await call('render', { project: 'beat' }))
  assert.equal(heard.seconds, 18)
  assert.ok(heard.loudness_lufs > -40 && heard.loudness_lufs < 0)
  const midi = await ask('/api/projects/beat/midi')
  assert.equal(Buffer.from(await midi.arrayBuffer()).toString('latin1', 0, 4), 'MThd')
  await client.close(); socket.close()

  await stop(); await start()
  const again = await json('/api/projects/beat')
  assert.deepEqual(again.edits.map((e: Obj) => e.label), ['Louder', 'Echo'])
  assert.equal((await ask(new URL(heard.listen).pathname, { headers: { range: 'bytes=0-43' } })).status, 206)
})

test('recordings and films are kept, in parts too, and the engine plays them', async () => {
  const sound = tone(3)
  assert.equal((await json('/api/projects/beat/recordings/tone.wav', { method: 'PUT', body: sound })).status, 201)
  const project = { offscreen: 1, name: 'Tone', length_seconds: 25, tracks: [{ id: 'tone', clips: [], source: { type: 'file', file: 'recordings/tone.wav' } }] }
  delete (project.tracks[0] as Obj).clips
  assert.match((await create('tone', project)).error, /recordings\/tone\.wav/)  // not in this project yet
  assert.equal((await create('tone', { ...project, tracks: [] })).status, 201)
  assert.equal((await json('/api/projects/tone/recordings/tone.wav', { method: 'PUT', body: sound })).status, 201)
  const socket = new WebSocket(`${url.replace('http', 'ws')}/live?project=tone`, { headers: { cookie, origin: url } })
  const answer = new Promise<Obj>(done => socket.on('message', d => { const m = JSON.parse(String(d)); if (m.ref) done(m) }))
  socket.once('open', () => socket.send(JSON.stringify({ do: 'edit', label: 'Tone', ops: [{ op: 'add', to: 'tracks', item: project.tracks[0] }], ref: 1 })))
  assert.equal((await answer).type, 'done')
  socket.close()
  const done = await json('/api/projects/tone/render', { method: 'POST', body: '{}' })
  assert.equal(done.measured.seconds, 25)  // three slices and two parts
  assert.ok(Math.abs(done.measured.peak + 10.3) < 0.2, JSON.stringify(done.measured))
  assert.deepEqual(done.measured.silences, [{ from: 3, to: 25 }])
  const wav = Buffer.from(await (await ask(done.file)).arrayBuffer())
  assert.equal(wav.length, 44 + 25 * 288000)

  const film = new Uint8Array(randomBytes(13 << 20)), at = '/api/projects/tone/film/scene.mp4', half = 6 << 20
  const put = (from: number, to: number) => json(`${at}?from=${from}&size=${film.length}`, { method: 'PUT', body: film.subarray(from, to) })
  assert.deepEqual(await put(0, half), { status: 202, file: 'film/scene.mp4', size: half, whole: false })
  assert.equal((await put(2 * half, film.length)).status, 409)
  assert.equal((await ask('/files/tone/film/scene.mp4')).status, 404)
  assert.equal((await put(half, 2 * half)).status, 202)
  assert.equal((await put(2 * half, film.length)).status, 201)
  const part = await ask('/files/tone/film/scene.mp4', { headers: { range: `bytes=${half - 5}-${half + 4}` } })
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(film.subarray(half - 5, half + 5)))
})

test('an instrument of the library plays, and only what is heard is loaded', async () => {
  const sound = tone(20), files = Array.from({ length: 20 }, (_, i) => `s${i}.wav`)  // together more than a render has room for
  for (const f of files.slice(0, 18)) assert.equal((await json(`/api/library/many/${f}`, { method: 'PUT', body: sound })).status, 201)
  const source = (n: number) => ({ type: 'sampler', groups: [{ id: 'all', zones: files.slice(0, n).map((f, i) => ({ id: `s${i}`, file: `library/many/${f}`, root: 40 + i, keys: [40 + i, 40 + i] })) }] })
  const add = (n: number) => json('/api/library/many', { method: 'POST', body: JSON.stringify({ name: 'Many', instrument: { id: 'tones', name: 'Tones', source: source(n) } }) })
  assert.match((await add(20)).error, /s18.wav" has not arrived/)
  assert.deepEqual((await add(18)).keys, [40, 57])
  const { call, client } = await claude(), notes = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ start: i, length: 0.9, pitch: from + i }))
  await create('sampled', { offscreen: 1, length_seconds: 22, tracks: [{ id: 'one', source: { type: 'synth', notes: notes(40, 3) } }, { id: 'all', source: { type: 'synth', notes: notes(40, 18) } }] })
  for (const track of ['one', 'all']) assert.match((await call('add_instrument', { project: 'sampled', instrument: 'many/tones', track })).content[0].text, /E2 to A3/)
  assert.ok(JSON.parse((await call('render', { project: 'sampled', track: 'one' })).content[0].text).peak_db > -20)
  assert.match((await call('render', { project: 'sampled', track: 'all' })).content[0].text, /more than 60 MB/)
  assert.match((await json('/api/library/many', { method: 'DELETE' })).error, /still plays it/)
  await call('edit_project', { project: 'sampled', label: 'Empty', operations: [{ op: 'set', at: 'tracks', value: [] }] })
  assert.equal((await json('/api/library/many', { method: 'DELETE' })).status, 200)
  assert.equal((await ask('/files/library/many/s1.wav')).status, 404)
  await client.close()
})

test('Claude copies a project with its recordings', async () => {
  const { call, client } = await claude()
  assert.match((await call('copy_project', { project: 'tone', new_id: 'tone-2', name: 'Copy' })).content[0].text, /Copied/)
  const [one, two] = [await json('/api/projects/tone'), await json('/api/projects/tone-2')]
  assert.deepEqual(two.project.tracks, one.project.tracks)
  const files = [...JSON.stringify(one.project).matchAll(/"((?:recordings|film)\/[^"]+)"/g)].map(m => m[1])
  assert.ok(files.length)
  for (const f of files) assert.ok(Buffer.from(await (await ask(`/files/tone-2/${f}`)).arrayBuffer()).equals(Buffer.from(await (await ask(`/files/tone/${f}`)).arrayBuffer())), f)
  assert.ok(JSON.parse((await call('render', { project: 'tone-2', to: 2 })).content[0].text).loudness_lufs > -60)
  await client.close()
})

test('Claude hears one track, and sees its spectrum', async () => {
  const notes = [{ start: 1, length: 2, pitch: 34 }, { start: 21, length: 1, pitch: 46 }, { start: 21, length: 1, pitch: 50 }]
  const project = { offscreen: 1, name: 'Brass', length_seconds: 24, master: { inserts: [{ type: 'limiter' }], level_db: -30 }, tracks: [
    { id: 'brass', level_db: -20, children: [{ id: 'tuba', mute: true, level_db: -6, source: { type: 'synth', oscillators: [{ id: 'main', wave: 'square' }], notes }, sends: [{ to: 'hall' }] }] },
    { id: 'wind', solo: true, source: { type: 'noise' } }, { id: 'hall', kind: 'bus', inserts: [{ type: 'reverb' }] }] }
  assert.deepEqual(await create('brass', project), { status: 201, id: 'brass' })
  const { call, client } = await claude(), before = await json('/api/projects/brass')
  const { content: [text, picture] } = await call('render', { project: 'brass', track: 'brass/tuba', to: 22.5, analysis: true, spectrogram: true }), heard = JSON.parse(text.text)
  assert.deepEqual([heard.track, heard.seconds, heard.waiting_plugins], ['brass/tuba', 22.5, undefined])  // three slices and two parts
  assert.deepEqual(heard.analysis.analysed, { from: 1, to: 3 })
  assert.deepEqual([heard.analysis.written_note, Math.abs(heard.analysis.cents_from_written) < 5], ['A#1', true])
  assert.ok(heard.silences[0].from === 0 && heard.loudness_lufs > -25, text.text)  // the noise, the level of the group and the master stay out
  assert.deepEqual([picture.type, picture.mimeType, Buffer.from(picture.data, 'base64').toString('latin1', 1, 4)], ['image', 'image/png', 'PNG'])
  const chord = JSON.parse((await call('render', { project: 'brass', track: 'brass', from: 20.5, analysis: true })).content[0].text)
  assert.deepEqual([chord.analysis.fundamental_hz, chord.analysis.harmonics_db], [null, null])
  assert.equal((await ask(new URL(heard.listen).pathname, { headers: { range: 'bytes=0-43' } })).status, 206)
  const around = JSON.parse((await call('render', { project: 'brass', track: 'brass/tuba', from: 20.5, headphones: true })).content[0].text)
  assert.ok(around.headphones && around.loudness_lufs > -60)
  assert.match((await call('render', { project: 'brass', track: 'horns' })).content[0].text, /no track, group, bus or layer that plays at "horns"/)
  assert.match((await call('render', { project: 'brass', stems: true })).content[0].text, /one "track" at a time/)
  assert.deepEqual(await json('/api/projects/brass'), before)
  const table = await call('measure_tracks', { project: 'brass', tracks: ['brass/tuba', 'mix'], sections: [{ name: 'first', from: 1, to: 3 }, { name: 'rest', from: 4, to: 20 }, { name: 'chord', from: 21, to: 22 }] })
  const rows = table.content[0].text.split('\n').map((l: string) => l.split('|').map(c => c.trim()).slice(1, -1))
  assert.ok(rows[2][0] === 'brass/tuba' && Number(rows[2][1]) < 0 && rows[2][2] === '-' && Number(rows[2][3]) < 0 && Number(rows[3][2]) < 0, table.content[0].text)
  const together = await Promise.all([1, 2, 3].map(to => call('render', { project: 'brass', to })))
  assert.deepEqual(together.map(r => JSON.parse(r.content[0].text).seconds), [1, 2, 3])
  await client.close()
})

test('Claude reads the parameters of a plugin and sees its window, without a page', async () => {
  const kontrol = '5653544E694B4B6B6F6D706C65746520', at = 'keys/source/synth'
  const source = { type: 'plugin', plugins: [{ id: 'synth', plugin: kontrol, parameters: { 7: 0.25 } }], notes: [{ start: 0, length: 1, pitch: 60 }] }
  assert.equal((await create('window', { offscreen: 1, name: 'Window', length_seconds: 2, tracks: [{ id: 'keys', source }] })).status, 201)
  const { call, client } = await claude(), say = async (name: string, args: Obj = {}) => { const r = await call(name, args); return { wrong: r.isError === true, text: r.content[0].text as string, picture: r.content[1] } }
  assert.deepEqual(JSON.parse((await say('render', { project: 'window' })).text).waiting_plugins, [{ path: 'keys/source', state: 'missing' }])
  for (const [name, args] of [['list_plugins', {}], ['read_plugin_parameters', { plugin: kontrol }], ['see_plugin_window', { project: 'window', address: at }]] as const) {
    const r = await say(name, args)
    assert.ok(r.wrong && /not connected/.test(r.text), `${name}: ${r.text}`)
  }

  const pc = new WebSocket(`${url.replace('http', 'ws')}/plugins`, { headers: { authorization: `Bearer ${await token()}` } }), asked: Obj[] = [], about = { computer: 'STUDIO', shows: true, plugins: [{ plugin: kontrol, name: 'Komplete Kontrol', maker: 'Native Instruments', instrument: true }, { plugin: 'AB'.repeat(16), name: 'Room', instrument: false }] }
  const tell = (m: Obj) => pc.send(JSON.stringify(m)), layer = 'window:keys/source'
  const strip = (y: number, grey: number) => { const { data } = jpeg.encode({ width: 64, height: 32, data: new Uint8Array(64 * 32 * 4).fill(grey) }, 95); return { area: { id: 1, x: 0, y, wide: 64, high: 32, size: data.length }, data } }
  const send = (n: number, whole: boolean, part: ReturnType<typeof strip>) => {
    const head = Buffer.from(JSON.stringify({ type: 'picture', layer, at, n, whole, panes: [{ id: 1, x: 0, y: 0, wide: 64, high: 64 }], parts: [part.area] })), size = Buffer.alloc(4)
    size.writeUInt32LE(head.length); pc.send(Buffer.concat([size, head, part.data]))
  }
  const parameter = (n: number) => ({ id: String(n), name: n === 7 ? 'Filter Cutoff' : `Macro ${n}`, group: n === 7 ? 'Filter' : 'Macros', initial: 0.5, value: 0.5, reads: ['0', '1'] })
  pc.on('message', d => {
    const m = JSON.parse(String(d)); asked.push(m)
    if (m.do === 'list') tell({ type: 'ready', ...about })
    if (m.do === 'describe') for (const from of [0, 500]) tell({ type: 'described', plugin: m.plugin, from, of: 600, parameters: Array.from({ length: from ? 100 : 500 }, (_, i) => parameter(from + i)) })
    if (m.do === 'window') tell({ type: 'window', layer: m.layer, index: 0, at, open: m.open })
    if (m.do === 'hand' && m.whole) { send(1, true, strip(0, 40)); send(2, false, strip(32, 200)) }
  })
  await new Promise(done => pc.once('open', done))
  tell({ type: 'hello', protocol: 1, ...about }); tell({ type: 'ready', ...about })
  let list = await say('list_plugins', { search: 'native' })  // "ready" may arrive after the question
  for (let i = 0; i < 100 && /still searching/.test(list.text); ++i) { await new Promise(done => setTimeout(done, 50)); list = await say('list_plugins', { search: 'native' }) }
  assert.match(list.text, new RegExp(`1 of 2 plugins on STUDIO\\nKomplete Kontrol \\(Native Instruments\\): ${kontrol}, instrument`))
  assert.match((await say('read_plugin_parameters', { plugin: 'komplete kontrol' })).text, /^600 parameters, 600 fit, 100 shown/)
  const found = (await say('read_plugin_parameters', { project: 'window', address: at, search: 'cutoff' })).text.split('\n')
  assert.deepEqual([found.length, JSON.parse(found[1])], [2, { number: '7', name: 'Filter Cutoff', group: 'Filter', default: 0.5, reads: ['0', '1'], in_project: 0.25 }])
  assert.match((await say('read_plugin_parameters', { plugin: 'Massive' })).text, /no plugin called "Massive"/)

  const { text, picture } = await say('see_plugin_window', { project: 'window', address: at })
  assert.match(text, /64 x 64/)
  const seen = jpeg.decode(Buffer.from(picture.data, 'base64')), grey = (y: number) => seen.data[(y * 64 + 32) * 4]
  assert.ok(picture.mimeType === 'image/jpeg' && Math.abs(grey(10) - 40) < 12 && Math.abs(grey(50) - 200) < 12)
  for (let i = 0; i < 100 && !asked.some(m => m.do === 'window' && !m.open); ++i) await new Promise(done => setTimeout(done, 20))  // it can come after the answer
  assert.deepEqual(asked.filter(m => m.do === 'window').map(m => m.open), [true, false])  // it leaves the screen as it was
  assert.ok(asked.some(m => m.do === 'hand' && m.over) && asked.some(m => m.do === 'hand' && m.seen === 2))
  tell({ type: 'window', layer, index: 0, at, open: true })  // now the person opened it
  await say('see_plugin_window', { project: 'window', address: at })
  assert.deepEqual(asked.filter(m => m.do === 'window').map(m => m.open), [true, false, true])
  assert.match((await say('see_plugin_window', { project: 'window', address: 'keys/source/other' })).text, /no plugin at/)
  assert.deepEqual((await json('/api/projects/window')).edits, [])

  // Claude's hand: the program hears of it in order, the change belongs to Claude, and the window stays until the last steps.
  const from = asked.length, use = (more: Obj) => say('use_plugin_window', { project: 'window', address: at, ...more })
  const hands = () => asked.slice(from).flatMap(m => m.do === 'hand' ? (m.events ?? []) as Obj[] : [])
  assert.match((await use({ steps: [{ do: 'click', x: 10, y: 20, times: 2 }, { do: 'type', text: 'ho' }, { do: 'wait', seconds: 0.1 }] })).text, /64 x 64$/)
  assert.deepEqual(hands().map(e => e.do === 'key' ? e.key : e.do), ['move', 'down', 'up', 'down', 'up', 'h', 'o', 'up'])
  assert.deepEqual(hands()[1], { do: 'down', x: 10, y: 20, keys: 0, button: 0 })
  assert.deepEqual(asked.slice(from).filter(m => m.do === 'window').map(m => m.open), [true])
  tell({ type: 'changed', layer, project: 'window', at, moved: {}, holding: false, state: `plugins/${'0c'.repeat(32)}.vstpreset` })
  let edits: Obj[] = []
  for (let i = 0; i < 100 && !edits.length; ++i) { await new Promise(done => setTimeout(done, 20)); edits = (await json('/api/projects/window')).edits }
  assert.equal(edits[0].by, 'Claude')
  assert.match((await use({ close: true })).text, /closed now/)
  for (let i = 0; i < 100 && asked.at(-1)!.do !== 'window'; ++i) await new Promise(done => setTimeout(done, 20))
  assert.equal(asked.at(-1)!.open, false)
  assert.match((await use({ steps: [{ do: 'wait', seconds: 10 }, { do: 'wait', seconds: 10 }, { do: 'wait', seconds: 1 }] })).text, /20 seconds at most/)
  pc.close(); await client.close()
})

test('old bakes make room, but not the ones that play', async () => {
  const source = { type: 'plugin', plugins: [{ id: 'synth', plugin: '0123456789ABCDEF0123456789ABCDEF' }], notes: [{ beat: 0, beats: 1, pitch: 60 }] }
  assert.equal((await create('baked', { offscreen: 1, name: 'Baked', length_seconds: 4, tracks: [{ id: 'strings', source }] })).status, 201)
  const bakes = () => new Promise<Obj[]>(done => {
    const socket = new WebSocket(`${url.replace('http', 'ws')}/live?project=baked`, { headers: { cookie, origin: url } })
    socket.on('message', d => { const m = JSON.parse(String(d)); if (m.type === 'bakes') { done(m.bakes); socket.close() } })
  })
  const [{ key, state }] = await bakes(), other = '0b'.repeat(16), sound = tone(200)
  assert.equal(state, 'missing')
  const put = (name: string, body: Uint8Array<ArrayBuffer>) => json(`/api/projects/baked/${name}`, { method: 'PUT', body })
  assert.equal((await put(`baked/${key}.wav`, sound)).status, 201)
  await stop(); await start()  // the project is looked at again
  assert.equal((await bakes())[0].state, 'ready')
  assert.equal((await put(`baked/${other}.wav`, sound)).status, 201)
  assert.equal((await put('film/next.mp4', sound)).status, 201)  // 60 MB is all there is in this test
  assert.equal((await ask(`/files/baked/baked/${other}.wav`, { headers: { range: 'bytes=0-9' } })).status, 404)
  assert.equal((await ask(`/files/baked/baked/${key}.wav`, { headers: { range: 'bytes=0-9' } })).status, 206)
  assert.match((await put('film/more.mp4', sound)).error, /the storage is full/)
})

test('a long piece with many plugins renders, although its bakes are larger than the memory', async () => {
  await stop(); await start(1e9)  // more room than the test before needs
  const seconds = 60, paths = ['a', 'b', 'c', 'd', 'late'], late = 5.5
  const source = (n: number) => ({ type: 'plugin', tail_s: 0, plugins: [{ id: 'synth', plugin: '0123456789ABCDEF0123456789ABCDEF' }], notes: [{ start: 0, length: seconds - (n === 4 ? late : 0), pitch: 60 + n }] })
  const tracks = paths.map((id, n) => ({ id, level_db: 0, source: source(n) })) as Obj[]
  tracks[4] = { id: 'group', start: 2.5, children: [{ ...tracks[4], start: 3 }] }
  assert.equal((await create('many', { offscreen: 1, name: 'Many', length_seconds: seconds, tracks })).status, 201)
  const bakes = await new Promise<Obj[]>(done => {
    const socket = new WebSocket(`${url.replace('http', 'ws')}/live?project=many`, { headers: { cookie, origin: url } })
    socket.on('message', d => { const m = JSON.parse(String(d)); if (m.type === 'bakes') { done(m.bakes); socket.close() } })
  })
  assert.equal(bakes.length, 5)
  // Every bake steps to another level each second, so a sample tells where it comes from. The right side of "late" is alone.
  const level = (n: number, t: number) => (n + 1) / 100 + t / 10000
  for (const b of bakes) {
    const n = paths.indexOf(b.path.split('/').at(-2)), frames = 48000 * (seconds - (n === 4 ? late : 0)), wav = Buffer.alloc(44 + frames * 8)
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + frames * 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(3, 20); wav.writeUInt16LE(2, 22)
    wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(384000, 28); wav.writeUInt16LE(8, 32); wav.writeUInt16LE(32, 34); wav.write('data', 36); wav.writeUInt32LE(frames * 8, 40)
    const sound = new Float32Array(frames * 2)
    for (let i = 0; i < frames; ++i) { const x = level(n, Math.floor(i / 48000)); if (n < 4) sound[2 * i] = x; else sound[2 * i + 1] = x }
    Buffer.from(sound.buffer).copy(wav, 44)
    assert.equal((await json(`/api/projects/many/baked/${b.key}.wav`, { method: 'PUT', body: new Uint8Array(wav) })).status, 201)
  }
  await stop(); await start(1e9)  // the project is looked at again
  const { call, client } = await claude()
  const listen = async (args: Obj) => {
    const r = await call('render', { project: 'many', ...args })
    assert.ok(!r.isError, r.content[0].text)
    const said = JSON.parse(r.content[0].text), d = new DataView(await (await ask(new URL(said.listen).pathname)).arrayBuffer())
    assert.equal(said.waiting_plugins, undefined)
    return (t: number, side: number) => { const at = 44 + Math.round(t * 48000) * 6 + side * 3; return (d.getUint8(at) | d.getUint8(at + 1) << 8 | d.getInt8(at + 2) << 16) / 8388608 }
  }
  const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-5, `${what}: ${a} instead of ${b}`)
  const left = (t: number) => [0, 1, 2, 3].reduce((sum, n) => sum + level(n, Math.floor(t)), 0), right = (t: number) => t < late ? 0 : level(4, Math.floor(t - late))
  const mix = await listen({}), part = await listen({ from: 31.2, to: 40 }), alone = await listen({ track: 'b', from: 20, to: 24 })
  for (let t = 0.05; t < seconds - 0.05; t += 0.1) { near(mix(t, 0), left(t), `left at ${t}`); near(mix(t, 1), right(t), `right at ${t}`) }
  for (let t = 0.05; t < 8.7; t += 0.1) { near(part(t, 0), left(31.2 + t), `part at ${t}`); near(part(t, 1), right(31.2 + t), `right of the part at ${t}`) }
  for (let t = 0.05; t < 3.9; t += 0.1) near(alone(t, 0), level(1, Math.floor(20 + t)), `alone at ${t}`)
  await client.close()
})

async function claude() {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${await token()}` } } }))
  return { client, call: async (name: string, args: Obj) => await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Obj[] } }
}

async function token(): Promise<string> {
  const { createHash } = await import('node:crypto'), verifier = randomBytes(32).toString('base64url'), redirect = 'http://127.0.0.1:9999/callback'
  const { client_id } = await (await fetch(`${url}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }) })).json() as Obj
  const allowed = await fetch(`${url}/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ client_id, redirect_uri: redirect, response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', password }) })
  const code = new URL(allowed.headers.get('location')!).searchParams.get('code')!
  const r = await fetch(`${url}/oauth/token`, { method: 'POST', body: new URLSearchParams({ client_id, grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier }) })
  return (await r.json() as Obj).access_token
}
