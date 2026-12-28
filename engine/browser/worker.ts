// The engine in the background of a web page. The player starts it twice: one plays the project, and one calculates single
// sounds and waveforms, so that these never hold up the playback.
import type { Obj } from '../../server/src/address.ts'
import { glides } from '../../server/src/heard.ts'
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
export type Answer = { ref?: number; mistake?: string; sound?: Float32Array; waveform?: { rate: number; peaks: number[] } }
export type Piece = { jump: number; sound: Float32Array; from: number; peaks: Record<string, number>; reductions: Record<string, number>; last: boolean }

const rate = 48000, pieceFrames = 2400, ahead = 0.4 * rate  // an edit is heard after about `ahead`
const folder = 'project'

let engine: Engine | undefined, files = '', speaker: MessagePort | undefined
let wanted: Obj | undefined, loaded: Obj | undefined, following = false, anew = false, headphones = false
let playing = false, jump = 0, position = 0, waiting = 0, loop = { from: 0, to: 0 }
const given = new Set<string>(), absent = new Set<string>()
const jobs: Extract<Order, { ref: number }>[] = []
let working = false

const say = (answer: Answer, move: Transferable[] = []) => postMessage(answer, { transfer: move })
const explain = (e: unknown) => e instanceof EngineMistake ? e.message : `the sound engine stopped (${e instanceof Error ? e.message : e}). Reload the page`

// Fetches a file into the engine. Recordings and bakes never change under the same name, so the browser may keep them.
async function give(name: string, keep = true): Promise<boolean> {
  if (keep && given.has(name)) return true
  const r = await fetch(files + name.split('/').map(encodeURIComponent).join('/'), { cache: keep ? 'force-cache' : 'no-store' })
  if (r.status === 404) return false
  if (!r.ok) throw new EngineMistake(`"${name}" can't be loaded, the server answered ${r.status}`)
  engine!.ask({ do: 'give', name: `${folder}/${name}` }, new Uint8Array(await r.arrayBuffer()))
  given.add(name)
  return true
}

function* recordings(x: unknown): Generator<string> {
  if (Array.isArray(x)) for (const y of x) yield* recordings(y)
  else if (typeof x === 'object' && x !== null) {
    if ('type' in x && (x.type === 'file' || x.type === 'plugin') && 'file' in x && typeof x.file === 'string') yield x.file
    for (const y of Object.values(x)) yield* recordings(y)
  }
}

async function fetchFiles(project: Obj) {
  const names = new Set(recordings(project.tracks))
  for (const name of given) if (name.startsWith('recordings/') && !names.has(name)) { engine!.ask({ do: 'forget', name: `${folder}/${name}` }); given.delete(name) }
  await Promise.all([...names].map(name => give(name)))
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

function work() {
  if (working || following || !loaded) return
  const next = jobs.findIndex(j => j.do === 'sound'), job = jobs.splice(Math.max(0, next), 1)[0]  // a key that was struck goes first
  if (!job) return
  working = true
  const { ref, ...command } = job
  try {
    if (job.do === 'part') { const sound = part(job.from, job.to); say({ ref, sound }, [sound.buffer]) }
    else if (job.do === 'sound') { const { sound } = engine!.sound(command); say({ ref, sound }, [sound.buffer]) }
    else say({ ref, waveform: engine!.ask(command).reply })
  } catch (e) { say({ ref, mistake: explain(e) }) }
  setTimeout(() => { working = false; work() })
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
      default: jobs.push(data); return work()
    }
  } catch (e) { say({ mistake: explain(e) }) }
}
