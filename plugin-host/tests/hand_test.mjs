// Looks at the windows of real plugins from elsewhere, as a page does: turns a knob, opens a menu and closes it with a key.
// Leaves the pictures in a folder. Usage: node hand_test.mjs <program> <folder> <name of a plugin>...
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { WebSocketServer } = createRequire(new URL('../../server/package.json', import.meta.url))('ws')
const [program, folder, ...names] = process.argv.slice(2)
const wait = ms => new Promise(done => setTimeout(done, ms))
await mkdir(folder, { recursive: true })

// A server without a password. It takes every file, and forgets it.
const http = createServer(async (req, res) => { for await (const _ of req) { /* unread */ } res.writeHead(req.method === 'PUT' ? 201 : 404).end('{}') })
await new Promise(done => http.listen(0, '127.0.0.1', done))
let socket, take = () => {}
new WebSocketServer({ server: http, path: '/plugins' }).on('connection', s => {
  socket = s
  s.on('message', (d, isBinary) => {
    if (!isBinary && String(d) === 'ping') return s.send('pong')
    const n = isBinary ? 4 + d.readUInt32LE(0) : 0
    take(isBinary ? { ...JSON.parse(d.subarray(4, n)), bytes: d.subarray(n) } : JSON.parse(d))
  })
})
const child = spawn(program, ['connect', `http://127.0.0.1:${http.address().port}`], { stdio: ['ignore', 'inherit', 'inherit'] })
process.on('exit', () => child.kill())
child.on('exit', code => { console.log(`the program ended with ${code}`); process.exit(1) })

for (const name of names) {
  const layer = `film:${name}`, place = { layer, at: `${name}/plugin` }, heard = []
  let shown = {}, saves = 0
  const say = j => socket.send(JSON.stringify(j)), hand = h => say({ do: 'hand', ...place, seen: shown.n ?? 0, ...h })
  take = m => {
    if (m.layer && m.layer !== layer) return
    heard.push(m)
    if (m.type === 'picture') { shown = m; save(m); hand({}) }
    if (m.type === 'problem') console.log(`  ${m.message}`)
  }
  function save(m) {  // a page that puts the parts together again
    let from = 0
    const parts = m.parts.map(p => ({ ...p, file: m.bytes.subarray(from, from += p.size).toString('base64') }))
    void writeFile(join(folder, `${name}-${String(saves++).padStart(3, '0')}.json`), JSON.stringify({ n: m.n, whole: m.whole, panes: m.panes, parts }))
  }
  const until = async (what, fits, ms = 20_000) => { for (const end = performance.now() + ms; performance.now() < end; await wait(10)) { const m = heard.find(fits); if (m) return m } if (!what) return; try { execFileSync('pwsh', ['-File', join(import.meta.dirname, 'picture.ps1'), join(folder, 'failed.png')]) } catch { /* only a help */ } assert.fail(`${name}: no ${what} came. Heard ${JSON.stringify(heard.map(h => h.type))}`) }

  while (!socket) await wait(50)
  say({ do: 'list' })
  const known = (await until('list of plugins', m => m.type === 'ready', 60_000)).plugins.find(p => p.name === name)
  assert.ok(known, `${name} is not installed`)
  say({ do: 'job', layer, project: 'film', key: 'a'.repeat(32), job: { seconds: 10, ends: 8, tempo: [[0, 120]], channel: 1, chain: [{ plugin: known.plugin }], notes: [] }, places: [place.at] })
  say({ do: 'window', layer, index: 0, open: true })
  await until('window', m => m.type === 'window', 60_000)
  const asked = performance.now()
  hand({ whole: true })
  await until('picture', m => m.type === 'picture')
  const first = Math.round(performance.now() - asked)
  await wait(1500)
  const { wide, high } = shown.panes[0], size = heard.reduce((n, m) => n + (m.type === 'picture' ? m.bytes.length : 0), 0)
  console.log(`${name}: ${wide} x ${high}, ${size} bytes, and the first after ${first} ms`)
  assert.ok(size > 20_000, 'the picture is empty')

  // Pulls at many places, until a knob turns.
  let at
  for (let y = 0.12; !at && y < 0.95; y += 0.09)
    for (let x = 0.06; !at && x < 0.97; x += 0.07) {
      const p = { x: Math.round(x * wide), y: Math.round(y * high), keys: 0 }
      heard.length = 0
      hand({ events: [{ do: 'move', ...p }, { do: 'down', ...p, button: 0 }] })
      for (let i = 1; i < 6; ++i) { await wait(30); hand({ events: [{ do: 'move', ...p, x: p.x + 5 * i, y: p.y - 6 * i }] }) }
      hand({ events: [{ do: 'up', button: 0 }] })
      if (await until('', m => m.type === 'changed' && Object.keys(m.moved).length, 150)) at = p
      if (shown.panes.length > 1) { hand({ events: [{ do: 'key', key: 'Escape', keys: 0 }] }); await wait(300) }
    }
  assert.ok(at, `${name}: no knob turned`)
  await until('settled change', m => m.type === 'changed' && !m.holding)
  console.log(`  a knob at ${at.x}, ${at.y} turned`)
  await wait(500)

  const pressed = performance.now()
  hand({ events: [{ do: 'down', ...at, button: 2 }, { do: 'up', button: 2 }] })
  for (let i = 0; i < 300 && shown.panes.length < 2; ++i) await wait(10)
  if (shown.panes.length > 1) {
    console.log(`  a menu of ${shown.panes[1].wide} x ${shown.panes[1].high} opened after ${Math.round(performance.now() - pressed)} ms`)
    await wait(500)
    hand({ events: [{ do: 'key', key: 'Escape', keys: 0 }] })
    for (let i = 0; i < 300 && shown.panes.length > 1; ++i) await wait(10)
    assert.equal(shown.panes.length, 1, 'the key did not close the menu')
    console.log('  a key closed it')
  } else console.log('  it has no menu there')

  heard.length = 0
  await wait(3000)
  const still = heard.filter(m => m.type === 'picture')
  console.log(`  ${still.length} pictures and ${still.reduce((n, m) => n + m.bytes.length, 0)} bytes in 3 seconds without a hand`)
  hand({ over: true })
  say({ do: 'close', layer })
  await wait(500)
}
console.log('all good')
child.removeAllListeners('exit')
process.exit(0)
