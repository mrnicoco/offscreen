// The engine in the background of a web page. The player starts it twice: one plays the project, and one calculates single
// sounds and waveforms, so that these never hold up the playback.
import type { Obj } from '../../server/src/address.ts'
import { inLibrary, soundsOf, wavHead, write24 } from '../../server/src/files.ts'
import { glides } from '../../server/src/heard.ts'
import { type Measure, Meter } from '../../server/src/loudness.ts'
import { Engine, EngineMistake } from '../wasm/engine.ts'

export type Order =
  | { do: 'start'; files: string; speaker?: MessagePort }  // the address of the project's files
  | { do: 'load'; project: Obj; headphones: boolean }
  | { do: 'piece'; layer: string; from?: number; frames?: number; sound?: Float32Array }
  | { do: 'baked' }                                        // a plugin layer has a new recording
  | { do: 'play'; on: boolean; seconds: number; jump: number }
  | { do: 'loop'; from: number; to: number }
  | { do: 'sound'; ref: number; at: string; pitch: number; velocity: number; seconds: number }
  | { do: 'waveform'; ref: number; at: string }
  | { do: 'part'; ref: number; from: number; to: number }  // a part of the film, all at once
  | { do: 'write'; files: string; project: Obj; from: number; to: number; headphones: boolean }  // for a worker that does nothing else
export type Answer = { ref?: number; mistake?: string; sound?: Float32Array; waveform?: { rate: number; peaks: number[] }; written?: number; file?: Blob; measured?: Measure }
export type Piece = { jump: number; sound: Float32Array; from: number; peaks: Record<string, number>; reductions: Record<string, number>; last: boolean }

const rate = 48000, pieceFrames = 2400, ahead = 0.4 * rate  // an edit is heard after about `ahead`
const folder = 'project'

let engine: Engine | undefined, files = '', speaker: MessagePort | undefined
let wanted: Obj | undefined, loaded: Obj | undefined, following = false, anew = false, headphones = false
let playing = false, jump = 0, position = 0, waiting = 0, loop = { from: 0, to: 0 }
const given = new Set<string>(), absent = new Set<string>()
const named = new Set<string>(), sizes = new Map<string, number>()  // the recordings of samplers: those that the engine knows of, and the bytes of those that it has
const room = 8e8                                                    // bytes of these recordings, before the ones that no note plays any more are let go
const jobs: Extract<Order, { ref: number }>[] = []
let working = false

const say = (answer: Answer, move: Transferable[] = []) => postMessage(answer, { transfer: move })
const explain = (e: unknown) => e instanceof EngineMistake ? e.message : `the sound engine stopped (${e instanceof Error ? e.message : e}). Reload the page`

// Fetches a file into the engine. Recordings and bakes never change under the same name, so the browser may keep them.
async function give(name: string, keep = true): Promise<boolean> {
  if (keep && given.has(name)) return true
  const path = name.split('/').map(encodeURIComponent).join('/')
  const r = await fetch(new URL(inLibrary(name) ? `../${path}` : path, files), { cache: keep ? 'force-cache' : 'no-store' })
  if (r.status === 404) return false
  if (!r.ok) throw new EngineMistake(`"${name}" can't be loaded, the server answered ${r.status}`)
  const bytes = new Uint8Array(await r.arrayBuffer())
  engine!.ask({ do: 'give', name: `${folder}/${name}` }, bytes)
  given.add(name)
  if (named.has(name)) sizes.set(name, bytes.length)
  return true
}

function* recordings(x: unknown): Generator<string> {
  if (Array.isArray(x)) for (const y of x) yield* recordings(y)
  else if (typeof x === 'object' && x !== null) {
    if ('type' in x && (x.type === 'file' || x.type === 'plugin') && 'file' in x && typeof x.file === 'string') yield x.file
    if (!('type' in x) || x.type !== 'sampler') for (const y of Object.values(x)) yield* recordings(y)
  }
}
function* samplers(x: unknown): Generator<Obj> {
  if (Array.isArray(x)) for (const y of x) yield* samplers(y)
  else if (typeof x === 'object' && x !== null) { if ('type' in x && x.type === 'sampler') yield x as Obj; else for (const y of Object.values(x)) yield* samplers(y) }
}

// An instrument has many recordings, and its notes play only some of them. So the engine first hears that they are there,
// and then tells which ones it needs.
function name(project: Obj, files: Set<string>) {
  const all = new Set([...samplers(project.tracks)].flatMap(s => [...soundsOf(s)])), fresh = [...all].filter(n => !named.has(n))
  for (const n of named) if (!all.has(n)) {
    named.delete(n); sizes.delete(n)
    if (!files.has(n)) { engine!.ask({ do: 'forget', name: `${folder}/${n}` }); given.delete(n) }
  }
  if (fresh.length) engine!.ask({ do: 'give', names: fresh.map(n => `${folder}/${n}`) })
  for (const n of fresh) named.add(n)
}
async function bring(question: Obj) {
  if (!named.size) return
  const needed = (engine!.ask({ ...question, do: 'files' }).reply.files as string[]).filter(n => named.has(n)), wanted = new Set(needed)
  if ([...sizes.values()].reduce((a, b) => a + b, 0) > room) for (const n of [...sizes.keys()].filter(n => !wanted.has(n))) {
    engine!.ask({ do: 'forget', name: `${folder}/${n}` }); engine!.ask({ do: 'give', names: [`${folder}/${n}`] })
    given.delete(n); sizes.delete(n)
  }
  const gone: string[] = []
  await Promise.all(needed.map(async n => { if (!(await give(n))) gone.push(n) }))
  if (gone.length) say({ mistake: `${gone.length} recordings of an instrument are missing, such as ${gone[0]}` })
}

async function fetchFiles(project: Obj) {
  const names = new Set(recordings(project.tracks))
  for (const name of given) if (name.startsWith('recordings/') && !names.has(name) && !named.has(name)) { engine!.ask({ do: 'forget', name: `${folder}/${name}` }); given.delete(name) }
  await Promise.all([...names].map(name => give(name)))
  name(project, names)
  if (speaker) await bring({ project, folder })  // the other one gets what a single sound needs when somebody asks for it
  if (!JSON.stringify(project.tracks).includes('"plugins"')) return
  if (!absent.has('index') && !given.has('baked/index.json') && !(await give('baked/index.json', false))) absent.add('index')
  for (const { key, state } of engine!.ask({ do: 'check', project, folder }).reply.bakes ?? [])
    if (state !== 'ready' && !absent.has(key) && !(await give(`baked/${key}.wav`))) absent.add(key)
}

// Follows the newest version of the project. The old one plays until the files of the new one have arrived.
async function follow() {
  if (following || !engine) return
  following = true
  while (wanted) {
    const next = wanted
    try {
      await fetchFiles(next)
      if (wanted === next) { wanted = undefined; change(next) }
    } catch (e) { if (wanted === next) wanted = undefined; say({ mistake: explain(e) }) }
  }
  following = false
  if (jobs.length) work()
}

function change(next: Obj) {
  const sets = loaded && !anew && glides(loaded, next)
  if (sets) {
    try { for (const s of sets) engine!.ask({ do: 'set', ...s }); loaded = next; return } catch { /* a number that is not a setting, such as a start */ }
  }
  const first = !loaded
  engine!.ask({ do: 'load', project: next, folder, listen: headphones ? 'headphones' : 'stereo', ...(first ? { seconds: position } : {}) })
  loaded = next; anew = false
  if (first && loop.to) engine!.ask({ do: 'loop', ...loop })
  fill()
}

// Keeps enough sound in the speaker. Between two pieces, new orders can come in.
function fill() {
  if (!playing || !loaded || !speaker || waiting >= ahead) return
  try {
    if (loop.to && Math.abs(position - loop.to) < 1e-6) position = loop.from
    const untilTurn = position < loop.to ? Math.round((loop.to - position) * rate) : Infinity
    const { reply, sound } = engine!.sound({ do: 'render', frames: Math.max(1, Math.min(pieceFrames, untilTurn)) })
    const last = reply.position >= reply.length && untilTurn === Infinity
    const from = position
    waiting += sound.length / 2; position = reply.position
    speaker.postMessage({ jump, sound, from, peaks: reply.peaks, reductions: reply.reductions ?? {}, last } satisfies Piece, [sound.buffer])
    if (last) playing = false
    else setTimeout(fill)
  } catch (e) { playing = false; say({ mistake: explain(e) }) }
}

function part(from: number, to: number): Float32Array {
  // A jump fades over from the sound before. The second one fades from the same place, so nothing of an older version is heard.
  for (let i = 0; i < 2; ++i) engine!.ask({ do: 'seek', seconds: from })
  const out = new Float32Array(2 * Math.round((to - from) * rate))
  for (let at = 0; at < out.length;) { const { sound } = engine!.sound({ do: 'render', frames: Math.min(rate, (out.length - at) / 2) }); out.set(sound, at); at += sound.length }
  return out
}

async function work() {
  if (working || following || !loaded) return
  const next = jobs.findIndex(j => j.do === 'sound'), job = jobs.splice(Math.max(0, next), 1)[0]  // a key that was struck goes first
  if (!job) return
  working = true
  const { ref, ...command } = job
  try {
    if (job.do === 'part') {
      if (named.size) { await bring({ project: loaded, folder }); engine!.ask({ do: 'load', project: loaded, folder, listen: headphones ? 'headphones' : 'stereo' }) }
      const sound = part(job.from, job.to); say({ ref, sound }, [sound.buffer])
    } else {
      await bring({ ...command, all: job.do === 'waveform' })
      if (job.do === 'sound') { const { sound } = engine!.sound(command); say({ ref, sound }, [sound.buffer]) }
      else say({ ref, waveform: engine!.ask(command).reply })
    }
  } catch (e) { say({ ref, mistake: explain(e) }) }
  setTimeout(() => { working = false; work() })
}

// Calculates a part of the film as a WAV file, as fast as this computer can.
async function write({ files: at, project, from, to, headphones }: Extract<Order, { do: 'write' }>) {
  files = at; engine = await Engine.start()
  await fetchFiles(project)
  await bring({ project, folder })
  const start = Math.round(from * 3000) / 3000, frames = Math.round((to - start) * rate), meter = new Meter(), parts: Uint8Array<ArrayBuffer>[] = [new Uint8Array(wavHead(frames))]
  if (frames <= 0) throw new EngineMistake('there is nothing to write between these times')
  engine!.ask({ do: 'load', project, folder, seconds: start, listen: headphones ? 'headphones' : 'stereo' })
  for (let done = 0; done < frames;) {
    const { sound } = engine!.sound({ do: 'render', frames: Math.min(rate, frames - done) }), part = new Uint8Array(sound.length * 3)
    write24(sound, part, 0)
    for (let i = 1; i < sound.length; i += 2) meter.add(sound[i - 1]!, sound[i]!)
    parts.push(part); done += sound.length / 2
    say({ written: done / frames })
  }
  say({ file: new Blob(parts, { type: 'audio/wav' }), measured: meter.result() })
}

onmessage = async ({ data }: MessageEvent<Order>) => {
  try {
    switch (data.do) {
      case 'start':
        files = data.files; speaker = data.speaker
        if (speaker) speaker.onmessage = ({ data: done }: MessageEvent<{ jump: number; frames: number }>) => { if (done.jump === jump) { waiting -= done.frames; fill() } }
        engine = await Engine.start()
        return follow()
      case 'load': anew ||= data.headphones !== headphones; headphones = data.headphones; wanted = data.project; return follow()
      case 'piece': {
        const { sound, ...command } = data
        engine?.ask({ ...command, folder }, sound && new Uint8Array(sound.buffer, sound.byteOffset, sound.byteLength))
        return
      }
      case 'baked': absent.clear(); given.delete('baked/index.json'); anew = true; wanted ??= loaded; return follow()
      case 'play':
        jump = data.jump; waiting = 0; playing = data.on
        if (loaded) position = engine!.ask({ do: 'seek', seconds: data.seconds }).reply.position
        else position = data.seconds
        return fill()
      case 'loop':
        loop = { from: Math.round(data.from * 3000) / 3000, to: Math.round(data.to * 3000) / 3000 }  // the engine counts in steps of 16 samples
        if (loaded) engine!.ask({ do: 'loop', ...loop })
        return
      case 'write': return await write(data)
      default: jobs.push(data); return work()
    }
  } catch (e) { say({ mistake: explain(e) }) }
}
