// Everything between the interface and the Offscreen server: the live connection, and the sound that comes with it.
// The rest of the interface only knows `Connection`, so the sound can also be calculated somewhere else.
import type { Catalogue, Edit, Op, Project } from './types.ts'

export type Range = { from: number; to: number }
export type Listen = { solo?: string[]; mute?: string[] }

export type Events = {
  project(project: Project, edits: Edit[]): void
  edit(edit: Edit): void
  done(ref: number): void               // an edit, undo or restore with this ref is kept
  mistake(message: string, ref?: number): void
  playing(on: boolean): void
  lost(): void
}

export interface Connection {
  edit(ref: number, label: string, ops: Op[]): void
  undo(ref: number, edit: number): void
  restore(ref: number, edit: number): void
  try(ops: Op[]): void                   // heard by this person only, until an edit or an empty try
  play(): void
  pause(): void
  seek(seconds: number): void
  loop(range: Range | null): void
  listen(only: Listen): void
  strike(at: string, pitch: number, velocity: number, seconds: number): () => void  // plays at once, and returns how to let go
  now(): number                          // the moment of the film that is heard
  peak(at: string): number               // in dB, of what is heard now
  close(): void
}

export async function get<T>(path: string, options?: RequestInit): Promise<T> {
  const r = await fetch(path, options)
  if (r.status === 401) location.reload()  // the server shows its login page
  const answer = await r.json().catch(() => ({ error: `the server answered ${r.status}` }))
  if (!r.ok) throw new Error(answer.error)
  return answer as T
}
export type Listed = { id: string; name: string; seconds: number; changed: string }
export const listProjects = () => get<Listed[]>('/api/projects')
export const readCatalogue = () => get<Catalogue>('/api/catalogue')
export const createProject = (id: string, project: Project) => get<{ id: string }>('/api/projects', { method: 'POST', body: JSON.stringify({ id, project }) })

const rate = 48000
let context: AudioContext | undefined
const speaker = () => (context ??= new AudioContext({ sampleRate: rate, latencyHint: 'interactive' }))

type Chunk = { node: AudioBufferSourceNode; at: number; seconds: number; position: number; peaks: Record<string, number> }

export function connect(id: string, events: Events): Connection {
  const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/live?project=${encodeURIComponent(id)}`)
  socket.binaryType = 'arraybuffer'
  let closed = false, counter = 0, playing = false, position = 0, next = 0
  let chunks: Chunk[] = []
  const struck = new Map<string, Promise<AudioBuffer>>()

  const send = (message: object) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)) }
  const silence = () => { for (const c of chunks) c.node.stop(); chunks = []; next = 0 }
  const state = (on: boolean) => { if (on !== playing) { playing = on; events.playing(on) } }

  function heard(): Chunk | undefined {
    const t = speaker().currentTime
    while (chunks.length > 1 && chunks[1]!.at <= t) chunks.shift()
    return chunks[0]
  }
  function now() {
    if (!playing || !chunks.length) return position
    const c = heard()!, inside = Math.min(c.seconds, speaker().currentTime - c.at)
    return inside < 0 ? position : (position = c.position + inside)
  }

  // A piece of sound: the counter of the last jump, the moment of the film, and 16-bit stereo.
  function hear(data: ArrayBuffer) {
    const view = new DataView(data)
    if (!playing || view.getUint32(0, true) !== counter) return
    const samples = new Int16Array(data, 12), frames = samples.length / 2
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: rate })
    for (const side of [0, 1]) {
      const out = buffer.getChannelData(side)
      for (let i = 0; i < frames; ++i) out[i] = samples[2 * i + side]! / 32768
    }
    const node = new AudioBufferSourceNode(speaker(), { buffer })
    node.connect(speaker().destination)
    next = Math.max(next, speaker().currentTime + 0.03)
    node.start(next)
    chunks.push({ node, at: next, seconds: frames / rate, position: view.getFloat64(4, true), peaks: {} })
    next += frames / rate
  }

  socket.onclose = () => { silence(); state(false); if (!closed) events.lost() }
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return hear(data)
    const m = JSON.parse(data)
    switch (m.type) {
      case 'project': return events.project(m.project, m.edits)
      case 'edit': struck.clear(); return events.edit(m.edit)
      case 'done': return m.ref === undefined ? undefined : events.done(m.ref)
      case 'mistake': return events.mistake(m.message, m.ref)
      case 'flush': counter = m.counter; position = m.position; return silence()
      case 'meters': if (m.counter === counter && chunks.length) chunks.at(-1)!.peaks = m.peaks; return
      case 'ended': setTimeout(() => { if (m.counter === counter) state(false) }, Math.max(0, next - speaker().currentTime) * 1000)
    }
  }

  return {
    edit: (ref, label, ops) => send({ do: 'edit', ref, label, ops }),
    undo: (ref, edit) => send({ do: 'undo', ref, edit }),
    restore: (ref, edit) => send({ do: 'restore', ref, edit }),
    try: ops => send({ do: 'try', ops }),
    play() { void speaker().resume(); send({ do: 'play' }); state(true) },
    pause() {
      const at = now()
      silence(); state(false); position = at
      send({ do: 'pause' }); send({ do: 'seek', seconds: at })
    },
    seek(seconds) { silence(); position = seconds; send({ do: 'seek', seconds }) },
    loop: range => send({ do: 'loop', ...range }),
    listen: only => send({ do: 'listen', ...only }),
    strike(at, pitch, velocity, seconds) {
      const audio = speaker(), out = new GainNode(audio), asked = new URLSearchParams({ at, pitch: String(pitch), velocity: velocity.toFixed(1), seconds: String(seconds) }).toString()
      void audio.resume()
      out.connect(audio.destination)
      let sound = struck.get(asked), node: AudioBufferSourceNode | undefined, over = false
      if (!sound) {
        sound = fetch(`/api/projects/${id}/sound?${asked}`).then(async r => { if (!r.ok) throw new Error('no sound'); return audio.decodeAudioData(await r.arrayBuffer()) })
        struck.set(asked, sound)
        sound.catch(() => struck.delete(asked))
      }
      sound.then(buffer => { if (over) return; node = new AudioBufferSourceNode(audio, { buffer }); node.connect(out); node.start() }, () => {})
      return () => { over = true; out.gain.setTargetAtTime(0, audio.currentTime, 0.04); node?.stop(audio.currentTime + 0.3) }
    },
    now,
    peak: at => (playing && heard()?.peaks[at]) || -Infinity,
    close() { closed = true; silence(); socket.close() },
  }
}
