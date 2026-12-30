// Run after build.sh, with the engine that CMake builds: OFFSCREEN_ENGINE=../../build/offscreen node --test
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, EngineMistake } from './engine.ts'

const here = import.meta.dirname, program = process.env.OFFSCREEN_ENGINE ?? join(here, '../../build/offscreen')
const example = (name: string) => JSON.parse(readFileSync(join(here, `../examples/${name}.json`), 'utf8'))

// What the program answers to the same commands.
function native(commands: object[]) {
  const out = execFileSync(program, ['live', '--threads', '1'], { input: commands.map(c => JSON.stringify(c) + '\n').join(''), maxBuffer: 1 << 30 })
  const answers = []
  for (let at = 0; at < out.length;) {
    const text = out.readUInt32LE(at), size = out.readUInt32LE(at + 4 + text), from = at + 8 + text
    answers.push({ reply: JSON.parse(out.toString('utf8', at + 4, at + 4 + text)), sound: new Float32Array(out.buffer.slice(out.byteOffset + from, out.byteOffset + from + size)) })
    at = from + size
  }
  return answers
}

test('a web page hears the same as the program', async () => {
  for (const [name, listen] of [['orbit-ring', 'stereo'], ['patterns', 'stereo'], ['patterns', 'headphones']] as const) {
    const engine = await Engine.start()
    const commands = [{ do: 'load', project: example(name), listen }, { do: 'render', frames: 240000 }, { do: 'loop', from: 6, to: 7 }, { do: 'seek', seconds: 6.5 }, { do: 'render', frames: 96000 }]
    const began = performance.now(), mine = commands.map(c => engine.sound(c)), took = performance.now() - began
    const theirs = native(commands)
    for (const i of [1, 4]) {
      let worst = 0
      for (let k = 0; k < theirs[i].sound.length; ++k) worst = Math.max(worst, Math.abs(mine[i].sound[k] - theirs[i].sound[k]))
      assert.equal(mine[i].sound.length, theirs[i].sound.length)
      assert.ok(worst < 0.001, `${name}: ${worst}`)
    }
    console.log(`${name}, ${listen}: ${(7000 / took).toFixed(1)} times faster than real time`)
  }
})

test('files come from the page, and mistakes are explained', async () => {
  const engine = await Engine.start()
  const project = { offscreen: 1, length_seconds: 1, tracks: [{ id: 'a', source: { type: 'file', file: 'recordings/a.wav' } }] }
  assert.throws(() => engine.ask({ do: 'check', project, folder: 'p' }), (e: Error) => e instanceof EngineMistake && /cannot open/.test(e.message))
  engine.ask({ do: 'give', name: 'p/recordings/a.wav', frames: 48000, rate: 48000 })
  assert.equal(engine.ask({ do: 'check', project, folder: 'p' }).reply.length, 1)
  const wav = Buffer.alloc(44 + 9600)  // a tenth of a second of 16-bit mono
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(9600, 40)
  for (let i = 44; i < wav.length; i += 2) wav.writeInt16LE(16384, i)
  engine.ask({ do: 'give', name: 'p/recordings/a.wav' }, wav)
  engine.ask({ do: 'load', project, folder: 'p' })
  assert.ok(Math.abs(engine.sound({ do: 'render', frames: 4800 }).sound[2000] - 0.5) < 0.01)

  const midi = engine.ask({ do: 'export-midi', project: example('patterns') })
  assert.equal(Buffer.from(midi.data).toString('latin1', 0, 4), 'MThd')
  const back = engine.ask({ do: 'import-midi', project: { offscreen: 1, length_seconds: 1, tracks: [] }, name: 'Back' }, midi.data)
  assert.ok(back.reply.ops.some((o: any) => o.to === 'patterns'))

  const plugin = { offscreen: 1, length_seconds: 2, tracks: [{ id: 'keys', source: { type: 'plugin', plugins: [{ id: 'piano', plugin: '0123456789ABCDEF0123456789ABCDEF' }], notes: [{ start: 0, length: 1, pitch: 60 }] } }] }
  const [bake] = engine.ask({ do: 'check', project: plugin, folder: 'q' }).reply.bakes
  assert.equal(bake.state, 'missing')
  engine.ask({ do: 'give', name: `q/baked/${bake.key}.wav`, frames: 48000, rate: 48000 })
  assert.equal(engine.ask({ do: 'check', project: plugin, folder: 'q' }).reply.bakes[0].state, 'ready')
})

test('a long render hears the same without copies', async () => {
  const [one, two] = [await Engine.start(), await Engine.start()], project = example('patterns')
  one.ask({ do: 'load', project }); two.ask({ do: 'load', project })
  for (let i = 0; i < 20; ++i) assert.deepEqual(two.passing({ do: 'render', frames: 4800 }), one.sound({ do: 'render', frames: 4800 }).sound)
  assert.throws(() => two.passing({ do: 'nothing like this' }), EngineMistake)
})

test('an engine in the emptied memory of another one is a new one', async () => {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 32768 })
  for (const name of ['orbit-ring', 'patterns', 'orbit-ring']) {
    new Uint8Array(memory.buffer).fill(0)
    const [again, fresh] = [await Engine.start({ wasmMemory: memory }), await Engine.start()].map(e => { e.ask({ do: 'load', project: example(name) }); return e.sound({ do: 'render', frames: 96000 }).sound })
    assert.deepEqual(again, fresh, name)
  }
})
