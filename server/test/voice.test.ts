// Speech from the car, with a stand-in for Claude that answers what each test has written down.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { type Obj, type Op, read } from '../src/address.ts'
import { serve } from '../src/main.ts'
import { guard } from '../src/voice.ts'

const engine = process.env.OFFSCREEN_ENGINE ?? join(import.meta.dirname, '../../build/offscreen')
const example: Obj = JSON.parse(await readFile(join(import.meta.dirname, '../../engine/examples/orbit-ring.json'), 'utf8'))
const password = 'correct horse battery'
let folder: string, server: Awaited<ReturnType<typeof serve>>
let script: { status?: number; use?: [string, object][]; text?: string }[] = [], asked: any[] = []

const claude = createServer(async (req, res) => {
  let sent = ''
  for await (const piece of req) sent += piece
  asked.push(JSON.parse(sent))
  const next = script.shift() ?? { text: 'Fini.' }
  res.setHeader('content-type', 'application/json')
  if (next.status) return res.writeHead(next.status).end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'no' } }))
  const content = [...(next.text ? [{ type: 'text', text: next.text }] : []), ...(next.use ?? []).map(([name, input], i) => ({ type: 'tool_use', id: `toolu_${asked.length}_${i}`, name, input }))]
  res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content, stop_reason: next.use ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }))
})

before(async () => {
  await new Promise<void>(done => claude.listen(0, '127.0.0.1', done))
  folder = await mkdtemp(join(tmpdir(), 'offscreen-voice-'))
  server = await serve({ engine, data: folder, host: '127.0.0.1', port: 0, claude: { key: 'test', address: `http://127.0.0.1:${(claude.address() as { port: number }).port}` } })
  await server.projects.create('ring', structuredClone(example))
})
after(async () => { await server.close(); claude.close(); await rm(folder, { recursive: true }) })

const say = async (words: string, steps: typeof script, more: object = {}) => {
  script = steps; asked = []
  const r = await fetch(`${server.url}/api/projects/ring/voice`, { method: 'POST', body: JSON.stringify({ words, at: 6, from: 0, to: 12, ...more }) })
  return { status: r.status, ...(await r.json() as Obj) } as Record<string, any>
}
const results = (i: number) => asked[i].messages.at(-1).content as { is_error?: boolean; content: string }[]
const strings = async () => read((await server.projects.get('ring')).data, 'music/strings/level_db/value')

test('a wish becomes an edit, and a part to compare', async () => {
  const r = await say('un peu moins de cordes', [
    { use: [['read_part', { address: 'music/strings/level_db' }]] },
    { use: [['edit_project', { label: 'Cordes plus basses', operations: [{ op: 'set', at: 'music/strings/level_db', value: -12 }] }], ['let_hear', { from: 4, to: 300, compare: true }]] },
    { text: 'Les cordes sont deux décibels plus bas.' },
  ], { turns: [{ said: 'bonjour', answered: 'Salut.' }] })
  assert.equal(r.status, 200)
  assert.equal(r.say, 'Les cordes sont deux décibels plus bas.')
  assert.equal(r.edits.length, 1)
  assert.deepEqual(r.hear, { from: 4, to: 24, compare: true, solo: [], mute: [] })
  const project = await server.projects.get('ring')
  assert.equal(project.edits.at(-1)!.by, 'Claude (car)')
  assert.equal(await strings(), -12)
  assert.match(results(1)[0]!.content, /"value":-10/)
  assert.match(asked[0].messages[0].content, /pressed the button at 6 s/)
  assert.match(asked[0].messages[0].content, /Person: bonjour/)
  await project.undo('you', r.edits[0])
})

test('what took long to make is safe, and Claude is told so', async () => {
  const project = await server.projects.get('ring'), n = project.edits.length
  const r = await say('supprime la musique', [
    { use: [['edit_project', { label: 'Sans musique', operations: [{ op: 'remove', at: 'music' }] }]] },
    { use: [['edit_project', { label: 'Note', operations: [{ op: 'add', to: 'comments', item: { id: 'later', at_seconds: 6, text: 'Supprimer la musique ?', by: 'You' } }] }]] },
    { text: 'Je l’ai noté pour plus tard.' },
  ])
  assert.equal(results(1)[0]!.is_error, true)
  assert.match(results(1)[0]!.content, /can't be deleted/)
  assert.equal(project.edits.length, n + 1)
  assert.equal(r.edits.length, 1)
  assert.ok(read(project.data, 'music'))
})

test('the car changes settings and effects, and nothing else', () => {
  const p = structuredClone(example), first = (ops: Op[]) => () => guard(p, ops)
  for (const op of [
    { op: 'set', at: 'music/strings/level_db', value: -3 }, { op: 'remove', at: 'master/glue' }, { op: 'unset', at: 'music/strings/pan' }, { op: 'set', at: 'master/glue/ratio', value: 3 },
    { op: 'add', to: 'music/strings/inserts', item: { type: 'echo' } },
  ] as Op[]) assert.doesNotThrow(first([op]), JSON.stringify(op))
  for (const op of [
    { op: 'remove', at: 'music' }, { op: 'remove', at: 'music/strings' }, { op: 'set', at: 'music', value: {} }, { op: 'set', at: 'tracks', value: [] }, { op: 'unset', at: 'music/children' },
    { op: 'set', at: 'music/strings/source', value: {} }, { op: 'move', at: 'music/strings', to: 'tracks' }, { op: 'set', at: 'music/inserts', value: [] }, { op: 'set', at: 'tempo', value: [] },
  ] as Op[]) assert.throws(first([op]), /can't be deleted/, JSON.stringify(op))
})

test('a refused key is said in words, and a wrong question is refused', async () => {
  const r = await say('plus fort', [{ status: 401 }])
  assert.deepEqual([r.status, r.say, r.edits], [200, 'La clé de Claude est refusée.', []])
  assert.equal((await say('', [])).status, 400)
  assert.equal(asked.length, 0)
})

test('Claude can’t go on for ever', async () => {
  const r = await say('tourne en rond', Array.from({ length: 20 }, () => ({ use: [['read_part', { address: 'master' }]] as [string, object][] })))
  assert.equal(asked.length, 8)
  assert.match(r.say, /pas arrivé/)
})

test('without a key the page is told so, and the login leads back to the car', async () => {
  const other = await serve({ engine, data: join(folder, 'other'), host: '127.0.0.1', port: 0, password })
  try {
    assert.match(await (await fetch(`${other.url}/car`)).text(), /name="to" value="\/car"/)
    const login = (to: string) => fetch(`${other.url}/login`, { method: 'POST', body: new URLSearchParams({ password, to }), redirect: 'manual' })
    assert.equal((await login('https://elsewhere.example')).headers.get('location'), '/')
    const r = await login('/car'), cookie = r.headers.get('set-cookie')!.split(';')[0]!
    assert.equal(r.headers.get('location'), '/car')
    await other.projects.create('ring', structuredClone(example))
    assert.equal((await fetch(`${other.url}/api/projects/ring/voice`, { method: 'POST', headers: { cookie }, body: '{}' })).status, 501)
  } finally { await other.close() }
})
