import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { WebSocket } from 'ws'
import { apply, isObj, type Obj, type Op, read } from '../src/address.ts'
import { glides, heard } from '../src/heard.ts'
import { Disk } from '../src/disk.ts'
import { wavHead } from '../src/files.ts'
import { Meter } from '../src/loudness.ts'
import { serve } from '../src/main.ts'
import { Native } from '../src/native.ts'
import { Projects } from '../src/projects.ts'

const engine = process.env.OFFSCREEN_ENGINE ?? join(import.meta.dirname, '../../build/offscreen')
const example = async (name: string) => JSON.parse(await readFile(join(import.meta.dirname, `../../engine/examples/${name}.json`), 'utf8')) as Obj
const password = 'correct horse battery'
let folder: string, server: Awaited<ReturnType<typeof serve>>

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'offscreen-'))
  server = await serve({ engine, data: join(folder, 'served'), host: '127.0.0.1', port: 0, password, silence: 500 })
  await server.projects.create('beat', await example('patterns'))
})
after(async () => { await server.close(); await rm(folder, { recursive: true }) })

const form = (path: string, fields: Record<string, string>) => fetch(server.url + path, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual' })
const login = async () => (await form('/login', { password })).headers.get('set-cookie')!.split(';')[0]
const tick = (ms: number) => new Promise(done => setTimeout(done, ms))

test('every operation can be taken back', async () => {
  const p = await example('orbit-ring'), old = structuredClone(p)
  const steps: Op[] = [
    { op: 'set', at: 'music/strings/level_db', value: -3 },
    { op: 'set', at: 'music/strings/pan', value: 0.5 },
    { op: 'set', at: 'music/strings/pan/curve', value: [[0, 0], [2, -0.5]] },
    { op: 'add', to: 'music/strings/pan/modulators', item: { type: 'lfo', depth: 0.2 } },
    { op: 'set', at: 'music/strings/pan/lfo/rate_hz', value: 3 },
    { op: 'set', at: 'music/strings/pan', value: 0.1 },
    { op: 'add', to: 'music/strings/inserts', item: { type: 'echo' }, before: undefined },
    { op: 'move', at: 'music', to: 'tracks' },
    { op: 'remove', at: 'music/strings' },
    { op: 'set', at: 'tempo', value: [{ beat: 0, bpm: 90 }] },
  ]
  const back = steps.map(s => apply(p, s).back)
  assert.notDeepEqual(p, old)
  assert.throws(() => read(p, 'music/strings'), /nothing at/)
  for (const b of back.reverse()) apply(p, b)
  assert.ok(isObj(read(p, 'music/strings/level_db')))
  // What remains are empty lists and settings written as objects, which mean the same to the engine.
  const same = (x: unknown): unknown => Array.isArray(x) ? x.map(same) : x && typeof x === 'object'
    ? (k => k.length === 1 && k[0][0] === 'value' ? k[0][1] : k.length ? Object.fromEntries(k) : undefined)(Object.entries(x).map(([k, v]) => [k, same(v)] as const).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)).sort(([a], [b]) => a < b ? -1 : 1)) : x
  assert.deepEqual(same(p), same(old))
  assert.throws(() => apply(p, { op: 'set', at: '__proto__/x', value: 1 }), /not an address/)
})

test('a project that writes no master can still have effects and settings on it', async () => {
  const disk = new Disk(join(folder, 'no-master')), projects = new Projects(disk, new Native(engine, disk))
  const project = await projects.create('scene', { offscreen: 1, name: 'Scene', length_seconds: 4, tempo: [{ beat: 0, bpm: 120 }], tracks: [] })
  await project.edit('you', 'Limiter', [{ op: 'add', to: 'master/inserts', item: { type: 'limiter' } }])
  await project.edit('you', 'Quieter', [{ op: 'set', at: 'master/level_db', value: -6 }])
  assert.deepEqual(read(project.data, 'master'), { inserts: [{ type: 'limiter' }], level_db: -6 })
  const p: Obj = { tracks: [] }
  assert.throws(() => apply(p, { op: 'add', to: 'nobody/inserts', item: { type: 'limiter' } }), /nothing at/)
  apply(p, apply(p, { op: 'add', to: 'master/inserts', item: { type: 'limiter' } }).back)
  assert.deepEqual(read(p, 'master/inserts'), [])
  projects.close()
})

test('edits are kept, undone one by one, and survive a crash', async () => {
  const disk = new Disk(join(folder, 'kept')), projects = new Projects(disk, new Native(engine, disk))
  const p = await projects.create('film', await example('patterns'))
  await p.edit('You', 'Louder bass', [{ op: 'set', at: 'bass/level_db', value: -6 }])
  await p.edit('Claude', 'An echo', [{ op: 'add', to: 'bass/inserts', item: { type: 'echo', time_s: 0.2 } }])
  await p.edit('You', 'Shorter echo', [{ op: 'set', at: 'bass/echo/time_s', value: 0.1 }])
  await assert.rejects(p.edit('You', 'Wrong', [{ op: 'set', at: 'bass/level_db', value: 0 }, { op: 'set', at: 'bass/pan', value: 9 }]), /outside -1 to 1/)
  assert.equal(read(p.data, 'bass/level_db'), -6)
  await p.undo('You', 1)
  assert.equal(read(p.data, 'bass/level_db'), -12)
  assert.equal(read(p.data, 'bass/echo/time_s'), 0.1)
  await assert.rejects(p.undo('You', 2), /a later edit changed the same place/)
  await assert.rejects(p.undo('You', 1), /already undone/)
  await p.undo('You', 4)  // the undo itself
  assert.equal(p.edits.at(-1)!.label, 'Redo: Louder bass')
  assert.equal(read(p.data, 'bass/level_db'), -6)
  await p.undo('You', 1)
  await assert.rejects(p.edit('Claude', 'Secrets', [{ op: 'set', at: 'bass/source', value: { type: 'file', file: '../../secret.wav' } }]), /not a file of this project/)
  await Promise.all(Array.from({ length: 20 }, (_, i) => p.edit('You', `Pan ${i}`, [{ op: 'set', at: 'bass/pan', value: i / 20 }])))
  const last = p.edits.at(-1)!.n
  assert.equal(last, 26)

  // The history was written, but the project was not, and the next line was cut.
  const lost = { n: last + 1, at: '', by: 'You', label: 'Lost', ops: [{ op: 'set', at: 'bass/pan', value: -1 }], back: [] }
  await appendFile(join(disk.folder(p.id), 'history.jsonl'), JSON.stringify(lost) + '\n{"n": 28, "a')
  projects.close()
  const again = new Projects(disk, new Native(engine, disk)), q = await again.get('film')
  assert.equal(read(q.data, 'bass/pan'), -1)
  await q.restore('You', 3)
  assert.equal(read(q.data, 'bass/level_db'), -6)
  assert.equal(read(q.data, 'bass/echo/time_s'), 0.1)
  assert.throws(() => read(q.data, 'bass/pan'), /nothing at/)
  await assert.rejects(again.get('../film'), /can't be the id/)
  again.close()
})

test('nobody gets in without the password', async () => {
  assert.match(await (await fetch(server.url)).text(), /type="password"/)
  for (const path of ['/api/projects', '/api/projects/beat', '/files/beat/x.wav', '/api/catalogue']) assert.equal((await fetch(server.url + path)).status, 401)
  const refused = await fetch(`${server.url}/mcp`, { method: 'POST', body: '{}' })
  assert.equal(refused.status, 401)
  assert.match(refused.headers.get('www-authenticate')!, /resource_metadata="http.*oauth-protected-resource\/mcp"/)
  assert.equal((await form('/login', { password: 'wrong' })).status, 403)
  const cookie = await login()
  assert.equal((await fetch(`${server.url}/api/projects`, { headers: { cookie } })).status, 200)
  assert.equal((await fetch(`${server.url}/api/projects`, { method: 'POST', headers: { cookie, origin: 'https://evil.example' }, body: '{}' })).status, 403)
  for (const headers of [{ cookie, origin: 'https://evil.example' }, { origin: server.url }] as Record<string, string>[]) {
    const s = new WebSocket(`${server.url.replace('http', 'ws')}/live?project=beat`, { headers })
    assert.match(await new Promise<string>(done => { s.on('error', e => done(e.message)); s.on('open', () => done('open')) }), /403/)
  }
  await assert.rejects(serve({ engine, data: folder, host: '0.0.0.0', port: 0 }), /set OFFSCREEN_PASSWORD/)
})

async function connect() {
  const meta = await (await fetch(`${server.url}/.well-known/oauth-protected-resource/mcp`)).json() as { resource: string; authorization_servers: string[] }
  const oauth = await (await fetch(`${meta.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json() as Record<string, string>
  const register = (redirect: string) => fetch(oauth.registration_endpoint, { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }) })
  assert.equal((await register('https://evil.example/callback')).status, 400)
  const redirect = 'https://claude.ai/api/mcp/auth_callback', client = await (await register(redirect)).json() as { client_id: string }
  const verifier = randomBytes(32).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url')
  const ask = { client_id: client.client_id, redirect_uri: redirect, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'a&b', resource: meta.resource }
  const page = await (await fetch(`${oauth.authorization_endpoint}?${new URLSearchParams(ask)}`)).text()
  assert.match(page, /return to claude\.ai/)
  assert.equal((await form('/oauth/authorize', { ...ask, password: 'wrong' })).status, 403)
  assert.equal((await form('/oauth/authorize', { ...ask, redirect_uri: 'https://claude.ai/other', password })).status, 400)
  const code = async () => {
    const back = new URL((await form('/oauth/authorize', { ...ask, password })).headers.get('location')!)
    assert.equal(back.searchParams.get('state'), 'a&b')
    return back.searchParams.get('code')!
  }
  const exchange = (fields: Record<string, string>) => form('/oauth/token', { client_id: client.client_id, ...fields })
  assert.equal((await exchange({ grant_type: 'authorization_code', code: await code(), redirect_uri: redirect, code_verifier: 'guess' })).status, 400)
  const good = await code(), fields = { grant_type: 'authorization_code', code: good, redirect_uri: redirect, code_verifier: verifier }
  const first = await (await exchange(fields)).json() as Record<string, string>
  assert.equal((await exchange(fields)).status, 400)  // a code works once
  const second = await (await exchange({ grant_type: 'refresh_token', refresh_token: first.refresh_token })).json() as Record<string, string>
  assert.deepEqual(await (await exchange({ grant_type: 'refresh_token', refresh_token: first.refresh_token })).json(), { error: 'invalid_grant' })
  return second.access_token
}

test('Claude signs in, reads, edits, renders and undoes', async () => {
  const token = await connect()
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  const call = async (name: string, args: object) => {
    const r = await client.callTool({ name, arguments: args as Record<string, unknown> })
    return { wrong: r.isError === true, text: (r.content as { text: string }[])[0].text, content: r.content as { resource?: { blob: string } }[] }
  }
  assert.equal((await client.listTools()).tools.length, 22)
  assert.match((await call('list_projects', {})).text, /beat: One beat/)
  assert.match((await call('read_project', { project: 'beat' })).text, /bass: synth, 2 placements; level_db -12/)
  assert.match((await call('read_format', {})).text, /Drum pads/)
  assert.match((await call('read_catalogue', { section: 'effects' })).text, /reverb/)
  const loud = JSON.parse((await call('render', { project: 'beat', from: 4, to: 10 })).text)
  assert.equal(loud.seconds, 6)
  const wrong = await call('edit_project', { project: 'beat', label: 'x', operations: [{ op: 'add', to: 'bass/inserts', item: { type: 'flanger' } }] })
  assert.ok(wrong.wrong && /Choose one of: lowpass/.test(wrong.text))
  assert.match((await call('edit_project', { project: 'beat', label: 'Quieter', operations: [{ op: 'set', at: 'master/level_db', value: -10 }] })).text, /1\. Quieter \(Claude/)
  const soft = JSON.parse((await call('render', { project: 'beat', from: 4, to: 10 })).text)
  assert.ok(Math.abs(loud.loudness_lufs - soft.loudness_lufs - 10) < 0.3, `${loud.loudness_lufs} then ${soft.loudness_lufs}`)
  assert.match((await call('undo_edit', { project: 'beat', edit: 1 })).text, /undoes 1/)
  const before = JSON.stringify((await server.projects.get('beat')).data)
  const bass = await call('render', { project: 'beat', track: 'bass', from: 2, to: 5, analysis: true, spectrogram: true }), about = JSON.parse(bass.text)
  assert.deepEqual([about.track, about.seconds, about.analysis.cents_from_written === null], ['bass', 3, false])
  assert.equal((bass.content[1] as { mimeType?: string }).mimeType, 'image/png')
  assert.match((await call('render', { project: 'beat', track: 'nobody' })).text, /no track, group, bus or layer that plays at "nobody"/)
  assert.match((await call('read_format', {})).text, /azimuth_deg/)
  assert.match((await call('render', { project: 'beat', headphones: true, stems: true })).text, /choose either "stems" or "headphones"/)
  assert.equal(JSON.stringify((await server.projects.get('beat')).data), before)
  assert.match((await call('edit_project', { project: 'beat', label: 'Bass on the left', operations: [{ op: 'set', at: 'bass/azimuth_deg', value: 90 }] })).text, /Bass on the left/)
  assert.match((await call('read_project', { project: 'beat' })).text, /azimuth_deg 90/)
  const sides = async (headphones: boolean) => {
    const { listen } = JSON.parse((await call('render', { project: 'beat', track: 'bass', from: 2, to: 5, headphones })).text), sum = [0, 0]
    const wav = await readFile(join(folder, 'served', decodeURIComponent(new URL(listen).pathname.replace('/files/', ''))))
    for (let i = 44; i + 6 <= wav.length; i += 6) for (const side of [0, 1]) sum[side]! += wav.readIntLE(i + 3 * side, 3) ** 2
    return 10 * Math.log10(sum[0]! / sum[1]!)
  }
  assert.ok(Math.abs(await sides(false)) < 0.1 && (await sides(true)) > 2)
  assert.match((await call('undo_edit', { project: 'beat', edit: 3 })).text, /undoes 3/)
  assert.match((await call('list_plugins', {})).text, /not connected/)
  const midi = (await call('export_midi', { project: 'beat' })).content[1].resource!.blob
  await call('create_project', { id: 'copy', name: 'Copy', length_seconds: 4 })
  assert.match((await call('import_midi', { project: 'copy', name: 'Beat', data: midi })).text, /Done/)
  assert.equal(read((await server.projects.get('copy')).data, 'length_seconds'), 19.143)  // 32 beats at 112 bpm, and 2 seconds
  assert.match((await call('import_midi', { project: 'copy', name: 'Beat', data: midi, at_seconds: 3 })).text, /Done/)
  assert.match((await call('read_project', { project: 'copy' })).text, /beat\/drums/)

  const cookie = await login()
  const part = await fetch(loud.listen, { headers: { cookie, range: 'bytes=0-43' } })
  assert.equal(part.status, 206)
  assert.equal(Buffer.from(await part.arrayBuffer()).toString('latin1', 0, 4), 'RIFF')
  await client.close()
})

test('Claude writes patterns, measures tracks by section, and copies a project with its files', async () => {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${await connect()}` } } }))
  const call = async (name: string, args: object) => { const r = await client.callTool({ name, arguments: args as Record<string, unknown> }); return { wrong: r.isError === true, text: (r.content as { text: string }[])[0].text } }
  const key = 'a'.repeat(64), drums = { id: 'drums', source: { type: 'drums' }, children: [{ id: 'kick', key: 36, source: { type: 'tone', hz: 50, decay_s: 0.3 } }] }
  const project = await server.projects.create('scene', { offscreen: 1, name: 'Scene', length_seconds: 8, tempo: [{ beat: 0, bpm: 60 }], master: { inserts: [{ type: 'limiter' }] }, tracks: [drums, { id: 'lead', level_db: -12, source: { type: 'synth' } }],
    markers: [{ id: 'one', at_seconds: 0, name: 'Quiet', kind: 'scene' }, { id: 'hit', at_seconds: 3, kind: 'cue' }, { id: 'two', at_seconds: 4, name: 'Loud', kind: 'scene' }] })

  assert.match((await call('write_pattern', { project: 'scene', pattern: 'theme', voices: ['D4:2@.3 E4 | F4:4@1'] })).text, /1\. Write the pattern theme .*\npatterns\/theme: 8 beats, 3 notes/s)
  assert.match((await call('write_pattern', { project: 'scene', pattern: 'beat', voices: ['kick:1 kick kick kick |'], drums: 'drums' })).text, /4 beats, 4 notes/)
  await project.edit('You', 'A bend', [{ op: 'add', to: 'patterns/theme/controls', item: { id: 'cc1', points: [[0, 0.5]] } }])
  assert.match((await call('write_pattern', { project: 'scene', pattern: 'theme', voices: ['D4:4@.3 | D4:4@1 |'], gate: 0.5 })).text, /Rewrite the pattern theme/)
  assert.equal((await call('read_pattern', { project: 'scene', pattern: 'theme' })).text, 'theme: 8 beats, moves cc1\nD4:2@.3 r | D4@1')
  assert.equal((await call('read_pattern', { project: 'scene', pattern: 'beat', drums: 'drums' })).text, 'beat: 4 beats\nkick kick kick kick |')
  assert.match((await call('write_pattern', { project: 'scene', pattern: 'theme', voices: ['D4:3 |'] })).text, /This bar has 3/)
  assert.match((await call('write_pattern', { project: 'scene', pattern: 'theme', voices: ['D4:9'], beats: 8 })).text, /only 8/)
  await project.edit('You', 'Play', [{ op: 'add', to: 'lead/source/placements', item: { id: 'a', pattern: 'theme', beat: 0 } }, { op: 'add', to: 'drums/source/placements', item: { id: 'a', pattern: 'beat', beat: 4 } }])

  const rows = (await call('measure_tracks', { project: 'scene' })).text.split('\n').map(l => l.split('|').map(c => c.trim()).slice(1, -1))
  assert.deepEqual([rows[0], rows.slice(2).map(r => r[0])], [['LUFS', 'Quiet (0-4 s)', 'Loud (4-8 s)', 'peak dB'], ['mix', 'drums', 'lead']])
  assert.equal(rows[3][1], '-')
  const alone = JSON.parse((await call('render', { project: 'scene', track: 'lead', from: 4, to: 8 })).text)
  assert.ok(Math.abs(Number(rows[4][2]) - alone.loudness_lufs) < 0.2 && Number(rows[4][1]) < Number(rows[4][2]) - 6, JSON.stringify(rows))
  assert.match((await call('measure_tracks', { project: 'scene', sections: [{ name: 'x', from: 1, to: 1.5 }] })).text, /less than 1 second/)
  const later = await server.projects.measure(project, ['drums', 'lead'], [{ from: 0, to: 2 }], -1)
  assert.deepEqual([later.found.map(f => f.track), later.left], [['drums'], ['lead']])
  assert.ok(!(await readdir(join(folder, 'served/scene/renders'))).some(f => f.startsWith('measure')))

  const sound = Buffer.concat([wavHead(48000), Buffer.alloc(48000 * 6, 7)]), put = (name: string, data: Buffer) => server.projects.store.write('scene', name, new Blob([Uint8Array.from(data)]).stream(), { from: 0, length: data.length })
  await put('recordings/rain.wav', sound); await put(`plugins/${key}.vstpreset`, Buffer.from('preset')); await put('film/scene.mp4', Buffer.from('film'))
  await project.edit('You', 'Files', [{ op: 'add', to: 'tracks', item: { id: 'rain', source: { type: 'file', file: 'recordings/rain.wav' } } }, { op: 'set', at: 'film', value: { file: 'film/scene.mp4' } },
    { op: 'add', to: 'tracks', item: { id: 'strings', source: { type: 'plugin', plugins: [{ id: 'synth', plugin: 'AB'.repeat(16), state: `plugins/${key}.vstpreset` }], notes: [{ start: 0, length: 1, pitch: 60 }] } } }])
  const bake = (await server.projects.sound.check('scene', project.data))[0], old = structuredClone(project.data)
  await put(`baked/${bake.key}.wav`, sound); await put('baked/index.json', Buffer.from(JSON.stringify({ [bake.path]: bake.key })))
  assert.match((await call('copy_project', { project: 'scene', new_id: 'scene-2', name: 'Scene, darker' })).text, /Copied scene to scene-2/)
  const copy = await server.projects.get('scene-2'), content = ({ history, name, ...rest }: Obj) => rest
  assert.deepEqual([content(copy.data), copy.data.name, copy.edits.map(e => e.label)], [content(old), 'Scene, darker', ['Copy of Scene']])
  assert.deepEqual((await server.projects.sound.check('scene-2', copy.data)).map(b => b.state), ['ready'])
  for (const file of ['recordings/rain.wav', `plugins/${key}.vstpreset`, 'film/scene.mp4']) assert.ok((await readFile(join(folder, 'served/scene-2', file))).equals(await readFile(join(folder, 'served/scene', file))))
  assert.deepEqual(project.data, old)
  assert.match((await call('copy_project', { project: 'scene', new_id: 'scene-2', name: 'Again' })).text, /already a project/)
  await client.close()
})

test('instruments of the library are shared by the projects', async () => {
  const cookie = await login(), api = `${server.url}/api/library`, ask = async (path: string, init: RequestInit = {}) => { const r = await fetch(api + path, { ...init, headers: { cookie } }); return { status: r.status, ...await r.json() as Obj } as Obj }
  const sound = Buffer.concat([wavHead(48000), Buffer.from(Int8Array.from({ length: 288000 }, (_, i) => (i % 3 === 2 ? 40 * Math.sin(Math.floor(i / 6) / 20) : 0)))]), file = 'library/test-pack/a3.wav'
  const source: Obj = { type: 'sampler', groups: [{ id: 'long', name: 'Long', switch: 24, zones: [{ id: 'a3', file, root: 57, keys: [50, 60] }] }, { id: 'short', switch: 25, zones: [{ id: 'a3', file, root: 57, keys: [50, 64], end: 9600 }] }] }
  const add = (more: Obj = {}) => ask('/test-pack', { method: 'POST', body: JSON.stringify({ name: 'Test pack', licence: 'CC0', instrument: { id: 'cello', name: 'Cello', source, ...more } }) })
  assert.match(String((await add()).error), /a3.wav" has not arrived/)
  assert.equal((await ask('/test-pack/a3.wav', { method: 'PUT', body: sound })).status, 201)
  assert.equal((await ask('/test-pack/a3.wav', { method: 'PUT', body: sound })).status, 200)
  assert.match(String((await ask('/test-pack/a3.wav', { method: 'PUT', body: sound.subarray(6) })).error), /already a file/)
  assert.match(String((await ask('/test-pack/A3.wav', { method: 'PUT', body: sound })).error), /small letters/)
  assert.match(String((await add({ source: { ...source, notes: [] } })).error), /has no "notes"/)
  assert.match(String((await add({ source: { ...source, voicing: 'wrong' } })).error), /voicing|wrong/)
  const cello = { id: 'cello', name: 'Cello', keys: [50, 64], switches: [{ key: 24, name: 'Long' }, { key: 25, name: 'short' }], zones: 2, bytes: sound.length }
  assert.deepEqual(await add(), { status: 201, ...cello })
  assert.deepEqual(await (await fetch(api, { headers: { cookie } })).json(), [{ id: 'test-pack', name: 'Test pack', licence: 'CC0', instruments: [cello] }])
  assert.deepEqual((await ask('/test-pack/cello')).source, source)
  assert.equal((await fetch(`${server.url}/files/${file}`, { headers: { cookie } })).status, 200)
  assert.equal((await fetch(api)).status, 401)

  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${await connect()}` } } }))
  const call = async (name: string, args: object) => { const r = await client.callTool({ name, arguments: args as Record<string, unknown> }); return (r.content as { text: string }[])[0].text }
  assert.match(await call('list_instruments', { search: 'cello' }), /^Test pack \(CC0\)\n  test-pack\/cello: Cello, D3 to E4, \d+\.\d MB\. C1 \(24\): Long, C#1 \(25\): short\n6 more are free to bring in/)
  assert.match(await call('list_instruments', { search: 'tuba', free: true }), /^VSCO 2 Community Edition \(CC0, free for any use\)\n  vsco-2-community-edition\/tuba-every-way-to-play: Tuba, every way to play\n/)
  assert.match(await call('list_instruments', { search: 'harp' }), /No instrument/)
  const notes = [{ start: 0, length: 1, pitch: 57 }], project = await server.projects.create('strings', { offscreen: 1, length_seconds: 3, tracks: [{ id: 'low', source: { type: 'synth', notes } }] })
  assert.match(await call('add_instrument', { project: 'strings', instrument: 'test-pack/cello' }), /The track is "cello". It plays D3 to E4. A note on one of these keys .* C1 Long, C#1 short/s)
  assert.match(await call('add_instrument', { project: 'strings', instrument: 'test-pack/cello', track: 'low', groups: ['short'] }), /The track is "low"/)
  assert.deepEqual(read(project.data, 'low/source'), { type: 'sampler', groups: [{ id: 'short', zones: (source.groups as Obj[])[1].zones }], notes })
  await project.edit('You', 'Tune', [{ op: 'set', at: 'cello/source/long/a3/tune', value: 0.5 }, { op: 'set', at: 'cello/source/long/cutoff_hz', value: 900 }])
  assert.match(await call('read_project', { project: 'strings' }), /low: sampler, 1 notes; group short: 1 zones/)
  const render = JSON.parse(await call('render', { project: 'strings', track: 'low' }))
  assert.ok(render.peak_db > -20 && render.peak_db < 0, JSON.stringify(render))
  await server.projects.copy(project, 'You', 'strings-2', 'Copy')
  assert.match(String((await ask('/test-pack', { method: 'DELETE' })).error), /"strings", "Copy" still play it/)
  for (const id of ['strings', 'strings-2']) await (await server.projects.get(id)).edit('You', 'Empty', [{ op: 'set', at: 'tracks', value: [] }])
  assert.equal((await ask('/test-pack/cello', { method: 'DELETE' })).status, 200)
  assert.deepEqual([await (await fetch(api, { headers: { cookie } })).json(), await readdir(join(folder, 'served/library'))], [[], ['index.json']])
  await assert.rejects(server.projects.create('library', { offscreen: 1, length_seconds: 1, tracks: [] }), /another id/)
  await client.close()
})

test('a browser hears the project and the edits of others', async () => {
  const cookie = await login(), project = await server.projects.create('heard', await example('patterns'))
  const socket = new WebSocket(`${server.url.replace('http', 'ws')}/live?project=heard`, { headers: { cookie, origin: server.url } })
  const told: Obj[] = [], sound: { counter: number; at: number; peak: number; left: number; right: number }[] = []
  socket.on('message', (data: Buffer, binary) => {
    if (!binary) return void told.push(JSON.parse(String(data)))
    let peak = 0
    const power = [0, 0]
    for (let i = 12; i < data.length; i += 2) { const v = data.readInt16LE(i); peak = Math.max(peak, Math.abs(v)); power[(i / 2) % 2] += v * v }
    sound.push({ counter: data.readUInt32LE(0), at: data.readDoubleLE(4), peak, left: power[0], right: power[1] })
  })
  const until = async (what: () => unknown) => { for (let i = 0; i < 300 && !what(); ++i) await tick(10); assert.ok(what()) }
  const send = (m: object) => socket.send(JSON.stringify(m))
  await until(() => told.some(m => m.type === 'project'))
  send({ do: 'seek', seconds: 4 }); send({ do: 'play' })
  await until(() => sound.length >= 8)
  assert.ok(sound[0].at >= 4 && sound.every((s, i) => !i || Math.abs(s.at - sound[i - 1].at - 0.1) < 1e-6), 'the pieces follow each other')
  assert.ok(sound.length < 12, 'it does not run far ahead')
  assert.ok(sound.some(s => s.peak > 5000))

  await project.edit('Claude', 'Silence', [{ op: 'set', at: 'master/level_db', value: -120 }])
  const then = sound.length
  await until(() => sound.length > then + 4)
  assert.ok(sound.at(-1)!.peak < 5)
  assert.ok(told.some(m => m.type === 'edit'))
  send({ do: 'undo', edit: 1, ref: 'u' })
  await until(() => told.some(m => m.type === 'done' && m.ref === 'u'))
  send({ do: 'edit', label: 'Two', ops: [{ op: 'add', to: 'bass/inserts', item: { type: 'saturator' } }], ref: 'e' })
  await until(() => told.some(m => m.type === 'done' && m.ref === 'e'))
  send({ do: 'edit', label: 'Wrong', ops: [{ op: 'remove', at: 'nobody' }], ref: 'w' })
  await until(() => told.some(m => m.type === 'mistake' && m.ref === 'w'))
  // On headphones, a sound at the left is louder in the left ear. In the stereo mix, its place changes nothing.
  send({ do: 'edit', label: 'Left', ops: [{ op: 'set', at: 'bass/azimuth_deg', value: 90 }, { op: 'set', at: 'drums/azimuth_deg', value: 90 }, { op: 'set', at: 'answer/azimuth_deg', value: 90 }, { op: 'set', at: 'master/level_db', value: 0 }], ref: 'l' })
  await until(() => told.some(m => m.type === 'done' && m.ref === 'l'))
  const sides = async () => { const from = sound.length + 3; await until(() => sound.length > from + 6); const some = sound.slice(from); return Math.sqrt(some.reduce((n, s) => n + s.left, 0) / some.reduce((n, s) => n + s.right, 0)) }
  send({ do: 'headphones', on: true })
  const around = await sides()
  send({ do: 'headphones', on: false })
  const stereo = await sides()
  assert.ok(around > 1.2 * stereo && Math.abs(stereo - 1) < 0.1, `${around} ${stereo}`)
  send({ do: 'undo', edit: 4 }); send({ do: 'undo', edit: 3 }); send({ do: 'loop', from: 6, to: 6.25 }); send({ do: 'seek', seconds: 6 })
  const heardAt = (from: number, layer: string) => Math.max(...told.slice(from).filter(m => m.type === 'meters').map(m => (m.peaks as Record<string, number>)[layer]))
  let since = sound.length
  await until(() => sound.length > since + 9)
  assert.ok(sound.slice(since + 2).every(s => s.at >= 6 && s.at < 6.25), 'it stays in the loop')
  send({ do: 'listen', solo: ['bass'] }); send({ do: 'try', ops: [{ op: 'set', at: 'bass/level_db', value: -60 }], ref: 't' })
  await until(() => told.some(m => m.type === 'done' && m.ref === 't'))
  since = sound.length
  await until(() => sound.length > since + 8)
  let from = told.length
  await until(() => told.length > from + 8)
  assert.ok(heardAt(from, 'drums') < -100 && heardAt(from, 'bass') < -50, `${heardAt(from, 'bass')}`)
  assert.equal(read(project.data, 'bass/level_db'), -12)
  send({ do: 'try', ops: [] }); send({ do: 'listen' }); send({ do: 'loop' })
  send({ do: 'try', ops: [{ op: 'remove', at: 'nobody' }], ref: 'n' })
  await until(() => told.some(m => m.type === 'mistake' && m.ref === 'n'))
  send({ do: 'seek', seconds: 17.5 })
  await until(() => told.some(m => m.type === 'ended'))
  socket.close()
})

test('one key, one waveform, and the MIDI of one pattern', async () => {
  const headers = { cookie: await login() }, at = `${server.url}/api/projects/beat`
  const key = Buffer.from(await (await fetch(`${at}/sound?at=bass&pitch=40&seconds=0.5`, { headers })).arrayBuffer())
  assert.equal(key.length, 44 + 24000 * 8)
  assert.ok(Array.from({ length: 48000 }, (_, i) => Math.abs(key.readFloatLE(44 + 4 * i))).some(x => x > 0.05))
  assert.equal((await fetch(`${at}/sound?at=nobody`, { headers })).status, 400)
  const wave = await (await fetch(`${at}/waveform?at=drums`, { headers })).json() as { rate: number; peaks: number[] }
  assert.ok(wave.rate === 100 && wave.peaks.length > 100 && Math.max(...wave.peaks) > 0.1)
  const one = await fetch(`${at}/midi?pattern=bass`, { headers }), midi = await one.arrayBuffer()
  assert.match(one.headers.get('content-disposition')!, /beat-bass\.mid/)
  const project = await server.projects.create('onto', await example('patterns')), tracks = (project.data.tracks as Obj[]).length
  const answer = await fetch(`${server.url}/api/projects/onto/midi?name=Riff&at=2&track=answer`, { method: 'POST', headers, body: midi })
  assert.equal(answer.status, 200, await answer.text())
  assert.equal((project.data.tracks as Obj[]).length, tracks)
  assert.equal((read(project.data, 'answer/source/placements') as Obj[]).length, 3)
})

test('one person can hear a part alone', () => {
  const p: Obj = { tracks: [{ id: 'a', level_db: { value: -6, modulators: [{ type: 'lfo', depth: 1 }] }, clips: [{ id: 'one' }, { id: 'two' }] }, { id: 'b', source: { type: 'synth', placements: [{ id: 'x' }, { id: 'y' }] } }] }
  const old = structuredClone(p), solo = heard(p, [], { solo: ['a/clips/two', 'b/source/x', 'gone'], mute: ['b'] })
  assert.deepEqual(p, old)
  assert.deepEqual([read(solo, 'a/solo'), read(solo, 'a/clips/one/mute'), (read(solo, 'a/clips/two') as Obj).mute], [true, true, undefined])
  assert.deepEqual([read(solo, 'b/solo'), read(solo, 'b/mute'), read(solo, 'b/source/y/mute')], [true, true, true])
  const tried = heard(p, [{ op: 'set', at: 'a/level_db', value: -9 }, { op: 'set', at: 'a/level_db/lfo/depth', value: 2 }], {})
  assert.deepEqual(glides(p, tried), [{ path: 'a/level_db', value: -9 }, { path: 'a/level_db/lfo/depth', value: 2 }])
  assert.deepEqual(glides(p, { ...p, history: { last: 4 }, comments: [] }), [])
  assert.equal(glides(p, solo), undefined)
})

test('a plugin layer waits for its bake', async () => {
  const project = await server.projects.create('plugins', { offscreen: 1, length_seconds: 2, tracks: [] }), said: string[] = []
  project.on('bakes', b => said.push(b.map(x => `${x.path} ${x.state}`).join()))
  await project.edit('You', 'Strings', [{ op: 'add', to: 'tracks', item: { id: 'strings', source: { type: 'plugin', plugins: [{ id: 'synth', plugin: '56534753786C6173757267652078742E' }], notes: [{ start: 0, length: 1, pitch: 60 }] } } }])
  const [{ key, job, path }] = project.bakes!
  assert.ok(job && path === 'strings/source')
  const baked = join(folder, 'served/plugins/baked')
  await mkdir(baked, { recursive: true })
  await writeFile(join(baked, `${key}.wav`), Buffer.concat([wavHead(4800, true), Buffer.alloc(38400)]))
  await project.recheck()
  assert.deepEqual(said, ['strings/source missing', 'strings/source ready'])
  assert.equal(project.bakes![0].job, undefined)
  assert.deepEqual((await server.projects.sound.job('plugins', project.data, 'strings/source')).job, job)
  await assert.rejects(server.projects.sound.job('plugins', project.data, 'strings'), /no plugins/)
})

test('the plugin program gets jobs, brings bakes, and its windows change the project', async () => {
  const key = await connect(), at = (path: string) => `${server.url.replace('http', 'ws')}${path}`, cookie = await login()
  const refused = new WebSocket(at('/plugins'), { headers: { authorization: 'Bearer wrong' } })
  assert.match(String(await new Promise(done => refused.once('error', done))), /401/)
  type Heard = { said: any[]; next(type: string, fits?: (m: any) => unknown): Promise<any>; send(m: object): void; piece(b: Buffer): void; ping(): void; close(): void }
  const open = async (path: string, headers: Record<string, string>): Promise<Heard> => {
    const socket = new WebSocket(at(path), { headers }), said: any[] = []
    socket.on('message', (d: Buffer, isBinary) => {
      if (isBinary && d.readUInt32LE(0) === 0xffffffff) { const n = 8 + d.readUInt32LE(4); return void said.push({ ...JSON.parse(String(d.subarray(8, n))), files: String(d.subarray(n)) }) }
      if (!isBinary && String(d) !== 'pong') said.push(JSON.parse(String(d)))
    })
    await new Promise((done, fail) => { socket.once('open', done); socket.once('error', fail) })
    return {
      said, send: m => socket.send(JSON.stringify(m)), piece: b => socket.send(b), ping: () => socket.send('ping'), close: () => socket.close(),
      async next(name, fits = () => true) {  // takes it out, with everything before it
        for (let i = 0; i < 500; ++i) {
          const n = said.findIndex(m => (m.type ?? m.do) === name && fits(m))
          if (n >= 0) return said.splice(0, n + 1)[n]
          await tick(10)
        }
        throw new Error(`no "${name}" came, but ${JSON.stringify(said).slice(0, 1500)}`)
      },
    }
  }
  const surge = '56534753786C6173757267652078742E', plugins = [{ plugin: surge, name: 'Surge XT', instrument: true }]
  const source = { type: 'plugin', notes: [{ start: 0, length: 1, pitch: 60 }], plugins: [{ id: 'off', plugin: surge, bypass: true }, { id: 'synth', name: 'Surge XT', plugin: surge, parameters: { 48: 0.7, 50: { value: 0.1, modulators: [{ type: 'lfo', depth: 0.1 }] } } }] } as Obj
  const project = await server.projects.create('window', { offscreen: 1, length_seconds: 2, tracks: [{ id: 'strings', source }] })

  const page = await open('/live?project=window', { cookie, origin: server.url })
  assert.equal((await page.next('plugins')).online, false)
  page.send({ do: 'window', at: 'strings/source/synth', open: true, ref: 1 })
  assert.match((await page.next('mistake')).message, /not connected/)

  // A computer that comes hears of what waits, and its bake arrives.
  const pc = await open('/plugins', { authorization: `Bearer ${key}` })
  pc.send({ type: 'hello', protocol: 1, computer: 'STUDIO', plugins: [] })
  const job = await pc.next('job', m => m.project === 'window'), layer = 'window:strings/source'
  assert.deepEqual([job.layer, job.places, job.job.chain.length], [layer, ['strings/source/synth'], 1])
  assert.deepEqual(await pc.next('bake', m => m.layer === layer), { do: 'bake', layer, after: 0 })
  pc.send({ type: 'scanning', done: 11, of: 87, name: 'Surge XT' })
  assert.deepEqual(await page.next('scanning'), { type: 'scanning', done: 11, of: 87, name: 'Surge XT' })
  page.send({ do: 'plugins' })  // a page that opens now sees it too
  assert.deepEqual((await page.next('plugins', m => m.scan)).scan, { done: 11, of: 87, name: 'Surge XT' })
  pc.send({ type: 'ready', computer: 'STUDIO', plugins })
  assert.deepEqual(await page.next('plugins', m => !m.searching && m.online), { type: 'plugins', online: true, computer: 'STUDIO', shows: false, live: false, version: '', searching: false, plugins })
  pc.send({ type: 'baking', layer, project: 'window', key: job.key, done: 0.5 })
  assert.deepEqual(await page.next('baking'), { type: 'baking', path: 'strings/source', key: job.key, done: 0.5 })
  const bring = async (name: string) => {
    const wav = Buffer.concat([wavHead(4800, true), Buffer.alloc(38400)])
    assert.equal((await fetch(`${server.url}/api/projects/window/baked/${name}.wav`, { method: 'PUT', headers: { authorization: `Bearer ${key}` }, body: wav })).status, 201)
    pc.send({ type: 'baked', layer, project: 'window', key: name })
    await page.next('bakes', m => m.bakes[0].state === 'ready')
    assert.deepEqual(JSON.parse(await readFile(join(folder, 'served/window/baked/index.json'), 'utf8')), { 'strings/source': name })
  }
  await bring(job.key)

  // The window opens although nothing waits for a bake, and a released knob is one edit.
  page.send({ do: 'window', at: 'strings/source/synth', open: true, ref: 2 })
  assert.deepEqual(await pc.next('window'), { do: 'window', layer, index: 0, open: true })
  page.send({ do: 'window', at: 'strings/source/off', open: true, ref: 3 })
  assert.match((await page.next('mistake')).message, /bypassed/)
  const changed = { type: 'changed', layer, project: 'window', at: 'strings/source/synth', moved: { 48: 0.2, 49: 0.3, 50: 0.4 } }, state = `plugins/${'0b'.repeat(32)}.vstpreset`
  pc.send({ ...changed, holding: true })
  assert.equal((await page.next('changed')).holding, true)
  assert.equal(project.edits.length, 0)
  pc.send({ ...changed, holding: false, state })
  assert.equal((await page.next('edit')).edit.label, 'Change Surge XT')
  const synth = read(project.data, 'strings/source/synth') as Obj
  assert.deepEqual([synth.state, synth.parameters], [state, { 48: 0.2, 50: { value: 0.1, modulators: [{ type: 'lfo', depth: 0.1 }] } }])
  const second = await pc.next('job', m => m.key !== job.key)
  assert.equal(second.job.chain[0].state, state)
  assert.equal((await pc.next('bake')).after, 3)  // the older bake plays meanwhile
  pc.send({ ...changed, moved: {}, holding: false, state })  // back where it was
  assert.deepEqual([(await pc.next('job', m => m.again)).key], [second.key])
  await bring(second.key)

  // The picture of the window reaches the page, and the hand of the page the computer.
  const shown = Buffer.from(JSON.stringify({ type: 'picture', layer, at: 'strings/source/synth', n: 1, whole: true, panes: [{ id: 5, x: 0, y: 0, wide: 9, high: 9 }], parts: [] })), length = Buffer.alloc(4)
  length.writeUInt32LE(shown.length)
  pc.piece(Buffer.concat([length, shown, Buffer.from('file')]))
  const picture = await page.next('picture')
  assert.deepEqual([picture.at, picture.layer, picture.files], ['strings/source/synth', undefined, 'file'])
  const events = [{ do: 'down', x: 4, y: 5, button: 0, keys: 1 }, { do: 'up', button: 0 }]
  page.send({ do: 'hand', at: 'strings/source/synth', seen: 1, events })
  assert.deepEqual(await pc.next('hand'), { do: 'hand', layer, at: 'strings/source/synth', seen: 1, events })

  // A direct line between the page and the computer: the server only carries the offer and the answer.
  const line = 'line-0001', offer = 'v=0\r\n'
  page.send({ do: 'live', path: 'strings/source', line, offer, ref: 20 })
  assert.match((await page.next('mistake')).message, /too old/)
  pc.send({ type: 'ready', computer: 'STUDIO', live: true, plugins })
  assert.equal((await page.next('plugins', m => m.live)).live, true)
  page.send({ do: 'live', path: 'strings/source', line, offer, ref: 21 })
  assert.deepEqual(await pc.next('live'), { do: 'live', layer, line, offer })
  pc.send({ type: 'live', layer, line, answer: 'v=1\r\n' })
  assert.deepEqual(await page.next('live'), { type: 'live', path: 'strings/source', line, answer: 'v=1\r\n' })
  page.send({ do: 'live', path: 'strings/source', line, over: true, ref: 22 })
  assert.deepEqual(await pc.next('live'), { do: 'live', layer, line, over: true })

  page.send({ do: 'render', path: 'strings/source', ref: 4, from: 48000, to: 96000 })
  assert.deepEqual(await pc.next('render'), { do: 'render', layer, ref: 4, from: 48000, to: 96000 })
  // This server plays for the page, so its engine takes the piece instead of the bake, which is silent.
  const head = Buffer.from(JSON.stringify({ type: 'piece', layer, ref: 4, from: 48000, frames: 9600, end: false })), size = Buffer.alloc(4)
  size.writeUInt32LE(head.length)
  pc.piece(Buffer.concat([size, head, Buffer.from(new Float32Array(19200).fill(0.5).buffer)]))
  await tick(100)
  page.send({ do: 'seek', seconds: 1, ref: 5 }); page.send({ do: 'play', ref: 6 })
  assert.ok((await page.next('meters', m => m.at > 1)).peaks.master > -12)
  page.send({ do: 'edit', label: 'A bass', ops: [{ op: 'add', to: 'tracks', item: { id: 'bass', source: { type: 'plugin', plugins: [{ id: 'synth', plugin: surge }], placements: [] } } }], ref: 7 })
  page.send({ do: 'window', at: 'bass/source/synth', open: true, ref: 8 })  // at once, before the edit is kept
  assert.deepEqual((await pc.next('job', m => m.layer === 'window:bass/source')).job.notes, [])
  assert.deepEqual(await pc.next('window'), { do: 'window', layer: 'window:bass/source', index: 0, open: true })
  await project.edit('Claude', 'Without strings', [{ op: 'remove', at: 'strings' }])
  assert.deepEqual(await pc.next('close'), { do: 'close', layer })
  pc.send({ ...changed, holding: false, state })  // its window was still open
  assert.match((await page.next('trouble')).message, /not taken/)
  // A computer that sleeps says no goodbye. It counts again once it is awake, and hears what it missed.
  pc.ping()
  await tick(700)
  page.send({ do: 'plugins' })
  assert.deepEqual(await page.next('plugins'), { type: 'plugins', online: false })
  await project.edit('Claude', 'Bass notes', [{ op: 'set', at: 'bass/source/notes', value: [{ start: 0, length: 1, pitch: 40 }] }])
  pc.ping()
  const alive = setInterval(() => pc.ping(), 100)
  await tick(50)
  page.send({ do: 'plugins' })
  await pc.next('list')
  pc.send({ type: 'ready', computer: 'STUDIO', plugins })
  assert.equal((await pc.next('job', m => m.layer === 'window:bass/source')).job.notes.length, 1)
  assert.equal((await page.next('plugins', m => m.computer)).online, true)
  clearInterval(alive)
  pc.close()
  assert.equal((await page.next('plugins')).online, false)
  page.close()
})

test('files arrive whole or in parts, and are read from anywhere', async () => {
  const cookie = await login(), at = `${server.url}/api/projects/beat/film/scene.mp4`, film = new Uint8Array(randomBytes(300_000))
  const put = (path: string, body: Uint8Array<ArrayBuffer>) => fetch(path, { method: 'PUT', headers: { cookie }, body })
  assert.equal((await fetch(at, { method: 'PUT', body: film })).status, 401)
  const first = await put(`${at}?from=0&size=300000`, film.subarray(0, 100_000))
  assert.deepEqual([first.status, await first.json()], [202, { file: 'film/scene.mp4', size: 100_000, whole: false }])
  assert.equal((await fetch(`${server.url}/files/beat/film/scene.mp4`, { headers: { cookie } })).status, 404)  // not before it is complete
  assert.equal((await put(`${at}?from=200000&size=300000`, film.subarray(200_000))).status, 409)
  assert.deepEqual(await (await fetch(at, { headers: { cookie } })).json(), { file: 'film/scene.mp4', size: 100_000, whole: false })
  assert.equal((await put(`${at}?from=100000&size=300000`, film.subarray(100_000))).status, 201)
  assert.equal((await put(at, film)).status, 400)  // a file is never replaced
  const part = await fetch(`${server.url}/files/beat/film/scene.mp4`, { headers: { cookie, range: 'bytes=99990-100009' } })
  assert.equal(part.headers.get('content-range'), 'bytes 99990-100009/300000')
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(film.subarray(99_990, 100_010)))
  assert.equal((await put(`${server.url}/api/projects/beat/film/page.html`, film)).status, 400)
  assert.equal((await put(`${server.url}/api/projects/beat/film/..%2F..%2Fx.mp4`, film)).status, 400)
})

test('the plugin program sends files with its key, and may repeat them', async () => {
  const headers = { authorization: `Bearer ${await connect()}` }, sound = new Uint8Array(randomBytes(1000)), at = `/api/projects/beat/baked/${'0a'.repeat(16)}.wav`
  const put = async (path: string) => (await fetch(server.url + path, { method: 'PUT', headers, body: sound })).status
  assert.deepEqual([await put(at), await put(at)], [201, 200])
  assert.equal(await put(`/api/projects/beat/plugins/${'0a'.repeat(32)}.vstpreset`), 201)
  assert.equal(await put('/api/projects/beat/baked/index.json'), 400)
  assert.equal((await (await fetch(`${server.url}/files/beat/baked/${'0a'.repeat(16)}.wav`, { headers })).arrayBuffer()).byteLength, 1000)
  assert.equal((await fetch(`${server.url}/api/projects`, { headers })).status, 401)  // the rest goes through MCP
})

test('loudness follows the standard', () => {  // EBU Tech 3341: a 1 kHz tone at -23 dB on both sides is -23 LUFS
  const tone = (seconds: number, silence: number) => {
    const m = new Meter(), g = 10 ** (-23 / 20)
    for (let i = 0; i < 48000 * seconds; ++i) { const x = g * Math.sin(2 * Math.PI * 1000 * i / 48000); m.add(x, x) }
    for (let i = 0; i < 48000 * silence; ++i) m.add(0, 0)
    return m.result()
  }
  assert.equal(tone(10, 0).loudness, -23)
  assert.equal(tone(10, 0).peak, -23)
  assert.deepEqual(tone(2, 1).silences, [{ from: 2, to: 3 }])
  assert.equal(new Meter().result().loudness, null)
})
