// Lets the program update itself from a release on this computer: a damaged one, one that has to wait for a window, and on
// Windows also one that does not start. Usage: node update_test.mjs <program> <test plugins> [<installer of a newer version> <its
// version> <installer of a program that does not start>]. With an installer, <program> is the installed one, and it is running
// with OFFSCREEN_PLUGINS_RELEASE=http://127.0.0.1:8123 and a data folder that names this server.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { WebSocketServer } = createRequire(new URL('../../server/package.json', import.meta.url))('ws')
const [program, plugins, setup, newer = '2099-01-01 bbbbbbb', broken] = process.argv.slice(2)
const wait = ms => new Promise(done => setTimeout(done, ms)), sha = x => createHash('sha256').update(x).digest('hex')
const tone = '0FF5C4EE000000000000000000000001', layer = 'film:strings', at = 'strings/tone', broke = '2099-01-02 ccccccc'

let release = {}, socket, heard = []
const http = createServer(async (req, res) => {
  for await (const _ of req) { /* unread */ }
  const file = release[req.url]
  if (file) return res.writeHead(302, { location: `/elsewhere${req.url}` }).end()  // as GitHub does
  const there = release[req.url.replace('/elsewhere', '')]
  res.writeHead(there ? 200 : req.method === 'PUT' ? 201 : 404).end(there ?? '{}')
})
new WebSocketServer({ server: http, path: '/plugins' }).on('connection', s => {
  socket = s
  s.on('message', (d, isBinary) => { if (isBinary) return; if (String(d) === 'ping') s.send('pong'); else heard.push(JSON.parse(d)) })
})
await new Promise(done => http.listen(8123, '127.0.0.1', done))
const say = j => socket.send(JSON.stringify(j))
async function until(what, fits, seconds = 30) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(50)) { const i = heard.findIndex(fits); if (i >= 0) { console.log(`ok: ${what}`); return heard.splice(0, i + 1).at(-1) } }
  assert.fail(`not so: ${what}. Heard ${JSON.stringify(heard.map(m => [m.type, m.version, m.update, m.message]))}`)
}
const offer = (version, file, hash = sha(file)) => { release = { '/latest.json': JSON.stringify({ version, sha256: hash }), '/offscreen-plugins-setup.exe': file } }

let child
if (!setup) {
  const folder = await mkdtemp(join(tmpdir(), 'offscreen-update-'))
  child = spawn(program, ['connect', 'http://127.0.0.1:8123'], { stdio: 'inherit', env: { ...process.env, OFFSCREEN_PLUGINS_DATA: folder, OFFSCREEN_PLUGINS_PATH: plugins, OFFSCREEN_PLUGINS_RELEASE: 'http://127.0.0.1:8123', OFFSCREEN_PLUGINS_INSTALLED: '1' } })
}
try {
  const file = setup ? await readFile(setup) : Buffer.from('an installer')
  const first = await until('the program is there, and can update itself', m => m.type === 'hello' && m.update, 60)
  await until('it knows its plugins', m => m.type === 'ready', 60)

  offer(newer, file, sha('another file'))
  say({ do: 'update' })
  await until('it refuses a file that is not the promised one', m => m.type === 'problem' && /damaged/.test(m.message))

  say({ do: 'job', layer, project: 'film', key: 'a'.repeat(32), job: { seconds: 2, ends: 1, tempo: [[0, 120]], channel: 1, chain: [{ plugin: tone }], notes: [] }, places: [at] })
  if (setup) { say({ do: 'window', layer, index: 0, open: true }); await until('a window is open', m => m.type === 'window' && m.open) }
  offer(newer, file)
  say({ do: 'update' })
  await until('the new version is ready', m => m.update?.state === 'ready' && m.update.version === newer)
  if (setup) {
    await wait(8000)
    assert.ok(!heard.some(m => m.type === 'hello' || m.update?.state === 'installing'), 'it did not wait for the window')
    say({ do: 'window', layer, index: 0, open: false })
  }
  await until('it installs', m => m.update?.state === 'installing')
  if (!setup) await until('Linux can\'t', m => m.update?.state === 'failed')
  else {
    assert.equal((await until('the new version is there', m => m.type === 'hello' && m.version !== first.version, 120)).version, newer)
    await until('it is up to date', m => m.type === 'ready' && m.update.state === 'none')
    await wait(8000)  // the old one looks whether it works
    offer(broke, await readFile(broken))
    say({ do: 'update' })
    await until('it installs one that does not start', m => m.update?.state === 'installing')
    assert.equal((await until('the one before is back', m => m.type === 'hello', 180)).version, newer)
    await until('it knows that the other failed, and leaves it', m => m.update?.state === 'failed' && m.update.version === broke, 60)
  }
  console.log('all good')
} finally { child?.kill() }
process.exit()
