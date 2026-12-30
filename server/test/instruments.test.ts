import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isObj, type Obj } from '../src/address.ts'
import { Bringer, offers } from '../src/instruments/bring.ts'
import { addressIn, free } from '../src/instruments/free.ts'
import { facts, type Folder } from '../src/instruments/groups.ts'
import { sf2 } from '../src/instruments/sf2.ts'
import { sfz } from '../src/instruments/sfz.ts'
import { spread, told, wavs } from '../src/instruments/wavs.ts'
import type { Library } from '../src/library.ts'
import type { Bytes, Store } from '../src/store.ts'

// A WAV file with a note, which may tell its key and its loop.
export function wav(frames = 1000, about?: { key: number; loop: [number, number] }, pitch = 440): Blob {
  const extra = about ? 68 : 0, b = Buffer.alloc(44 + frames * 2 + extra), n = 44 + frames * 2
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36); b.writeUInt32LE(frames * 2, 40)
  for (let i = 0; i < frames; ++i) b.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * pitch * i / 48000)), 44 + 2 * i)
  if (about) { b.write('smpl', n); b.writeUInt32LE(60, n + 4); b.writeUInt32LE(about.key, n + 20); b.writeUInt32LE(1, n + 36); b.writeUInt32LE(about.loop[0], n + 52); b.writeUInt32LE(about.loop[1] - 1, n + 56) }
  return new Blob([b])
}
const folder = (files: Record<string, string | Blob>): Folder => ({ names: Object.keys(files), read: async name => { const f = files[name]; return typeof f === 'string' ? new Blob([f]) : f } })
const made = async (text: string, files: Record<string, string | Blob>) => (await sfz(folder({ 'one.sfz': text, ...files }))[0].make())
const groups = (source: Obj) => source.groups as (Obj & { zones: Obj[] })[]

test('an SFZ file becomes groups and zones', async () => {
  const { source, sounds, remarks } = await made(`
    <control> default_path=Strings\\Long Notes\\ // with the slashes of Windows
    #define $REL 0.8
    <global> ampeg_release=$REL sw_default=c2
    <group> sw_last=c2 sw_label=Sustain amp_veltrack=50 volume=-3
    <region> sample=a #3 (p).WAV lokey=56 hikey=58 pitch_keycenter=a3 hivel=62
    <region> sample=a4.wav key=69 lovel=63 tune=-20 volume=2
    <group> sw_last=c#2 sw_label=Short
    <region> sample=a4.wav seq_length=2 seq_position=1 lokey=c4 hikey=c5 pitch_keycenter=69
    <region> sample=a4.wav seq_length=2 seq_position=2 lokey=c4 hikey=c5 pitch_keycenter=69 pan=-50 made_up=3`,
  { 'strings/Long Notes/A #3 (p).wav': wav(), 'strings/Long Notes/a4.wav': wav(1000, { key: 69, loop: [100, 900] }) })
  assert.deepEqual(source.switch, 36)
  assert.deepEqual(groups(source), [
    { id: 'sustain', name: 'Sustain', switch: 36, velocity_amount: 0.5, release_s: 0.8, zones: [
      { id: 'a3', file: 'strings-long-notes-a-s3-p.wav', root: 57, keys: [56, 58], velocities: [0, 0.4921], level_db: -3 },
      { id: 'a4', file: 'strings-long-notes-a4.wav', root: 69, keys: [69, 69], velocities: [0.4921, 1], tune: -0.2, level_db: 2, loop: { from: 100, to: 900 } }] },
    { id: 'short', name: 'Short', switch: 37, release_s: 0.8, zones: [
      { id: 'a4', file: 'strings-long-notes-a4.wav', root: 69, keys: [60, 72], loop: { from: 100, to: 900 }, round: 1 },
      { id: 'a4-2', file: 'strings-long-notes-a4.wav', root: 69, keys: [60, 72], pan: -0.5, loop: { from: 100, to: 900 }, round: 2 }] },
  ])
  assert.deepEqual([...sounds.keys()], ['strings-long-notes-a-s3-p.wav', 'strings-long-notes-a4.wav'])
  assert.deepEqual(remarks, ['left out: made_up'])
})

test('SFZ regions keep how they start, end, take turns and fade', async () => {
  const { source } = await made(`#include "more.txt"
    <region> sample=x.wav key=60 trigger=release rt_decay=6 lorand=0 hirand=0.5
    <region> sample=x.wav key=60 trigger=release rt_decay=6 lorand=0.5 hirand=1
    <region> sample=x.wav key=42 group=1 off_by=2 loop_mode=one_shot
    <region> sample=x.wav key=46 group=2 cutoff=1200 fil_type=lpf_4p fileg_depth=2400 fileg_sustain=0 fileg_decay=1
    <region> sample=x.wav key=50 loop_mode=loop_sustain loop_start=10 loop_end=99 pitchlfo_freq=5 pitchlfo_depth=30`,
  { 'more.txt': '<region> sample=x.wav xfin_locc1=20 xfin_hicc1=60\n<region> sample=x.wav xfout_locc1=20 xfout_hicc1=60\n<region> sample=gone.wav key=1 /* a\ncomment */', 'x.wav': wav() })
  const [fade, late, shot, open, looped] = groups(source)
  assert.equal(fade.dynamics, 'cc1')
  assert.deepEqual(fade.zones.map(z => [z.velocities, z.velocity_fades]), [[[0.1535, 1], [0.315, 0]], [[0, 0.4764], [0, 0.315]]])
  assert.deepEqual([late.play_on, late.held_decay_db, late.rounds, late.zones.map(z => z.round)], ['release', 6, 'random', [1, 2]])
  assert.deepEqual([shot.one_shot, shot.choke, open.choke], [true, '2', '2'])
  assert.deepEqual([open.filter, open.slope, open.cutoff_hz, open.filter_octaves], ['lowpass', 24, 1200, 2])
  assert.deepEqual(looped.zones[0].loop, { from: 10, to: 100, until_release: true })
  assert.ok(isObj(looped.pitch) && Array.isArray(looped.pitch.modulators))
})

test('an SFZ file without its recordings says which one is missing', async () => {
  await assert.rejects(made('<region> sample=gone.wav', {}), /"gone.wav" is missing/)
  await assert.rejects(made('nothing', {}), /no regions/)
})

// A SoundFont with one stereo recording in one preset.
function soundFont(): Blob {
  const text = (s: string, n: number) => { const b = Buffer.alloc(n); b.write(s, 0, n - 1, 'latin1'); return b }
  const words = (...n: number[]) => { const b = Buffer.alloc(n.length * 2); n.forEach((x, i) => b.writeInt16LE(x << 16 >> 16, i * 2)); return b }
  const chunk = (id: string, ...parts: Buffer[]) => { const data = Buffer.concat(parts), head = Buffer.alloc(8); head.write(id, 0); head.writeUInt32LE(data.length, 4); return Buffer.concat([head, data]) }
  const list = (id: string, ...parts: Buffer[]) => chunk('LIST', Buffer.from(id), ...parts)
  const header = (name: string, from: number, to: number, link: number, type: number) => { const b = Buffer.alloc(46); b.write(name, 0); [from, to, from + 10, Math.max(0, to - 10), 44100].forEach((x, i) => b.writeUInt32LE(x, 20 + 4 * i)); b.writeUInt8(69, 40); b.writeUInt16LE(link, 42); b.writeUInt16LE(type, 44); return b }
  const range = (low: number, high: number) => low | high << 8
  return new Blob([chunk('RIFF', Buffer.from('sfbk'), list('sdta', chunk('smpl', words(...Array.from({ length: 200 }, (_, i) => (i < 100 ? 1000 : -1000) + i)))),
    list('pdta', chunk('phdr', text('Warm', 20), words(5, 0, 0), Buffer.alloc(12), text('EOP', 20), words(0, 0, 1), Buffer.alloc(12)), chunk('pbag', words(0, 0, 2, 0)),
      chunk('pgen', words(51, 12, 41, 0)), chunk('inst', text('Pad', 20), words(0), text('EOI', 20), words(3)),
      chunk('ibag', words(0, 0, 2, 0, 6, 0, 10, 0)), chunk('igen', words(38, 1200, 48, 100), words(43, range(60, 72), 17, 500, 54, 1, 53, 1), words(43, range(60, 72), 17, -500, 54, 1, 53, 0)),
      chunk('shdr', header('Pad L', 0, 100, 1, 4), header('Pad R', 100, 200, 0, 2), header('EOS', 0, 0, 0, 0))))])
}

test('a preset of a SoundFont becomes a sampler, with both sides of a recording in one file', async () => {
  const [found, ...others] = await sf2(soundFont())
  assert.deepEqual([found.name, others.length], ['Warm', 0])
  const { source, sounds } = await found.make()
  assert.deepEqual(groups(source), [{ id: 'pad', name: 'Pad', level_db: -4, release_s: 1.2, zones: [{ id: 'a4', file: 'pad.wav', root: 69, keys: [60, 72], tune: 12, loop: { from: 10, to: 90 } }] }])
  const file = await sounds.get('pad.wav')!(), data = Buffer.from(await file.arrayBuffer())
  assert.deepEqual(await facts(file, 'pad.wav'), { frames: 100, rate: 44100 })
  assert.deepEqual([data.readInt16LE(44), data.readInt16LE(46), data.readInt16LE(48)], [1000, -900, 1001])
  await assert.rejects(sf2(new Blob(['RIFF1234WAVE    '])), /not a SoundFont/)
})

test('recordings are spread by their names', async () => {
  assert.deepEqual([told('Cello_A#2_mf_rr2.wav'), told('piano-060-v3.wav'), told('door slam.wav'), told('Vln Bb3 ff.wav')], [{ key: 46, layer: 4, round: 2 }, { key: 60, layer: 3 }, {}, { key: 58, layer: 6 }])
  const list = (...names: string[]) => names.map(name => ({ name, facts: { frames: 100, rate: 48000 } }))
  assert.deepEqual(spread(list('x_C4_p.wav', 'x_C4_f_rr1.wav', 'x_C4_f_rr2.wav', 'x_G4.wav')).map(z => [z.id, z.root, z.keys, z.velocities, z.round]), [
    ['c4', 60, [0, 63], [0, 0.5079], undefined], ['c4-2', 60, [0, 63], [0.5079, 1], 1], ['c4-3', 60, [0, 63], [0.5079, 1], 2], ['g4', 67, [64, 127], undefined, undefined]])
  assert.deepEqual(spread(list('step 10.wav', 'step 2.wav')).map(z => [z.file, z.keys, z.root]), [['step 2.wav', [36, 36], 36], ['step 10.wav', [37, 37], 37]])
  assert.deepEqual(spread(list('rain.wav')), [{ id: 'c4', file: 'rain.wav', root: 60 }])
  const { source } = await wavs(folder({ 'Bell.wav': wav(1000, { key: 72, loop: [0, 1000] }) }), 'Bell')
  assert.deepEqual(groups(source)[0], { id: 'bell', name: 'Bell', zones: [{ id: 'c5', file: 'bell.wav', root: 72, loop: { from: 0, to: 1000 } }] })
})

test('the free collections have an id of its own for each instrument, and are ready to be asked for', () => {
  const ids = offers.map(o => `${o.pack}/${o.id}`)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(ids.includes('vsco-2-community-edition/tuba-sustained'))
  assert.equal(addressIn(free[0], 'Strings/Cello #1/a b.wav').split('/').slice(6).join('/'), 'Strings/Cello%20%231/a%20b.wav')
})

test('a free instrument arrives over several calls, and is only read in parts at the end', async () => {
  const files: Record<string, string | Blob> = { 'TubaSus.sfz': Array.from({ length: 5 }, (_, i) => `<region> sample=Tuba\\t${i}.wav key=${40 + i}`).join('\n') }
  for (let i = 0; i < 5; ++i) files[`Tuba/t${i}.wav`] = wav(9000, { key: 40 + i, loop: [100, 8000] })
  const asked: string[] = [], stored = new Map<string, Uint8Array>(), added: Obj[] = []
  let broken = '', read = 0
  const web = (async (url: string) => {
    const path = decodeURIComponent(url.split('/').slice(6).join('/')), f = files[path]
    asked.push(path)
    return path === broken || f === undefined ? new Response('no', { status: 503 }) : new Response(f)
  }) as typeof fetch
  const store = {
    files: async () => [...stored].map(([name, b]) => ({ name: name.split('/')[1], size: b.length })),
    write: async (_: string, name: string, body: Bytes) => { const b = new Uint8Array(await new Response(body).arrayBuffer()); stored.set(name, b); return { size: b.length, whole: true } },
    read: async (_: string, name: string, range: (n: number) => { from: number; to: number }) => { const b = stored.get(name)!, { from, to } = range(b.length); read += to + 1 - from; return { size: b.length, from, to, body: new Blob([b.slice(from, to + 1)]).stream() } },
  } as unknown as Store
  const library = { add: async (pack: Obj, i: Obj) => { added.push({ pack, ...i }) } } as unknown as Library
  const bringer = new Bringer(library, store, { web, requests: 4 }), id = ['vsco-2-community-edition', 'tuba-sustained'] as const

  const first = bringer.bring(...id)
  await assert.rejects(bringer.bring(...id), /still on its way/)
  assert.deepEqual(await first, { name: 'Tuba, sustained', have: 3, of: 5, remarks: [], done: false })
  assert.equal(asked.length, 4)
  const last = await bringer.bring(...id)
  assert.deepEqual([last.have, last.done, asked.length, new Set(asked).size], [5, true, 7, 6])  // only its SFZ file came twice
  const [{ pack, source }] = added as [{ pack: Obj; source: Obj }]
  assert.equal(pack.name, free[0].name)
  assert.deepEqual(groups(source)[0].zones.map(z => [z.file, z.root, z.loop])[4], ['library/vsco-2-community-edition/tuba-t4.wav', 44, { from: 100, to: 8000 }])
  assert.ok(read < 5 * 9000, `${read} bytes were read again`)

  // What has come stays when a recording fails. If nothing comes, the call says why.
  stored.clear(); broken = 'Tuba/t2.wav'
  const cut = await new Bringer(library, store, { web }).bring(...id)
  assert.equal(cut.done, false)
  assert.match(cut.remarks[0], /t2.wav can't be fetched: GitHub answered 503/)
  for (let i = 0; i < 2; ++i) await new Bringer(library, store, { web }).bring(...id).catch(() => {})
  await assert.rejects(new Bringer(library, store, { web }).bring(...id), /GitHub answered 503/)
  await assert.rejects(bringer.bring('vsco-2-community-edition', 'kazoo'), /no free collection/)
})
