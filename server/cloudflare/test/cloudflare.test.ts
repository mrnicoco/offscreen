// Runs the Worker in Cloudflare's own runtime on this computer, with its database and its storage.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { WebSocket } from 'ws'

const root = join(import.meta.dirname, '../..'), password = 'correct horse battery'
let folder: string, url: string, worker: ChildProcess, cookie: string
type Obj = { [key: string]: any }

async function start() {
  const port = new URL(url).port
  worker = spawn(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--port', port, '--persist-to', folder, '--var', `OFFSCREEN_PASSWORD:${password}`, '--var', 'OFFSCREEN_STORAGE:60000000', '--log-level', 'error', '--show-interactive-dev-session', 'false'],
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
  assert.match(await (await ask('/')).text(), /<title>Offscreen/)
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
  assert.equal(done.measured.seconds, 25)  // two slices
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

async function token(): Promise<string> {
  const { createHash } = await import('node:crypto'), verifier = randomBytes(32).toString('base64url'), redirect = 'http://127.0.0.1:9999/callback'
  const { client_id } = await (await fetch(`${url}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }) })).json() as Obj
  const allowed = await fetch(`${url}/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ client_id, redirect_uri: redirect, response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', password }) })
  const code = new URL(allowed.headers.get('location')!).searchParams.get('code')!
  const r = await fetch(`${url}/oauth/token`, { method: 'POST', body: new URLSearchParams({ client_id, grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier }) })
  return (await r.json() as Obj).access_token
}
