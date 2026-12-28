// Looks at the windows of real plugins from elsewhere, as a page does: turns a knob, opens a menu and closes it with a key.
// Leaves the pictures in a folder. Usage: node hand_test.mjs <program> <folder> <name of a plugin>...
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const [program, folder, ...names] = process.argv.slice(2)
const library = JSON.parse(await readFile(join(process.env.OFFSCREEN_PLUGINS_DATA ?? join(process.env.LOCALAPPDATA, 'Offscreen Plugins'), 'plugins.json'), 'utf8'))
const wait = ms => new Promise(done => setTimeout(done, ms))
await mkdir(folder, { recursive: true })

for (const name of names) {
  const known = Object.entries(library).flatMap(([path, f]) => (f.plugins ?? []).map(p => ({ path, ...p }))).find(p => p.name === name)
  assert.ok(known, `${name} is not installed`)
  const child = spawn(program, ['worker'], { stdio: ['pipe', 'pipe', 'inherit'] }), heard = []
  child.on('exit', (code, signal) => { if (!over) console.log(`  the process ended with ${code ?? signal}`) })
  let over = false, all = Buffer.alloc(0), shown = {}, saves = 0
  const say = j => { const b = Buffer.from(JSON.stringify(j)), head = Buffer.alloc(8); head.writeUInt32LE(b.length); child.stdin.write(Buffer.concat([head, b])) }
  const hand = h => say({ do: 'hand', index: 0, seen: shown.n ?? 0, ...h })
  child.stdout.on('data', d => {
    for (all = Buffer.concat([all, d]); all.length >= 8;) {
      const n = all.readUInt32LE(0), more = all.readUInt32LE(4)
      if (all.length < 8 + n + more) return
      const m = { ...JSON.parse(all.subarray(8, 8 + n)), bytes: all.subarray(8 + n, 8 + n + more) }
      all = all.subarray(8 + n + more)
      if (m.type === 'picture') { shown = m; heard.push(m); save(m); hand({}) } else heard.push(m)
    }
  })
  function save(m) {  // a page that puts the parts together again
    let from = 0
    const parts = m.parts.map(p => ({ ...p, file: m.bytes.subarray(from, from += p.size).toString('base64') }))
    void writeFile(join(folder, `${name}-${String(saves++).padStart(3, '0')}.json`), JSON.stringify({ n: m.n, whole: m.whole, panes: m.panes, parts }))
  }
  const until = async (what, fits, ms = 20_000) => { for (const end = performance.now() + ms; performance.now() < end; await wait(10)) { const m = heard.find(fits); if (m) return m } if (!what) return; try { execFileSync('pwsh', ['-File', join(import.meta.dirname, 'picture.ps1'), join(folder, 'failed.png')]) } catch { /* only a help */ } assert.fail(`${name}: no ${what} came. Heard ${JSON.stringify(heard.map(h => h.type))}`) }

  say({ do: 'job', id: 1, layer: 'hand', job: { seconds: 10, ends: 8, tempo: [[0, 120]], channel: 1, chain: [{ plugin: known.plugin }], notes: [] }, paths: [known.path], states: [''], input: '' })
  say({ do: 'window', index: 0, open: true })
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
  over = true
  child.kill()
}
console.log('all good')
process.exit(0)
