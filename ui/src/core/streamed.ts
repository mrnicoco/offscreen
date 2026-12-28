// Plays the sound that the server calculates and sends along the live link.
import type { Player, PlayerEvents, Waveform } from './player.ts'

const rate = 48000
let context: AudioContext | undefined
const speaker = () => (context ??= new AudioContext({ sampleRate: rate, latencyHint: 'interactive' }))

type Levels = Record<string, number>
type Chunk = { node: AudioBufferSourceNode; at: number; seconds: number; position: number; peaks: Levels; reductions: Levels }
type Message = { type: string; counter?: number; position?: number; peaks?: Levels; reductions?: Levels }

export function streamed(id: string, send: (message: object) => void, events: PlayerEvents): { player: Player; hear(what: ArrayBuffer | Message): void } {
  let counter = 0, playing = false, position = 0, next = 0
  let chunks: Chunk[] = []
  const struck = new Map<string, Promise<AudioBuffer>>()
  const silence = () => { for (const c of chunks) c.node.stop(); chunks = []; next = 0 }
  const state = (on: boolean) => { if (on !== playing) { playing = on; events.playing(on) } }

  function heard(): Chunk | undefined {
    const t = speaker().currentTime
    while (chunks.length > 1 && chunks[1]!.at <= t) chunks.shift()
    return chunks[0]
  }
  function now() {
    const c = playing ? heard() : undefined
    if (!c) return position
    const inside = Math.min(c.seconds, speaker().currentTime - c.at)
    return inside < 0 ? position : (position = c.position + inside)
  }

  // A piece of sound: the counter of the last jump, the moment of the film, and 16-bit stereo.
  function play(data: ArrayBuffer) {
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
    chunks.push({ node, at: next, seconds: frames / rate, position: view.getFloat64(4, true), peaks: {}, reductions: {} })
    next += frames / rate
  }

  function hear(what: ArrayBuffer | Message) {
    if (what instanceof ArrayBuffer) return play(what)
    if (what.type === 'flush') { counter = what.counter!; position = what.position!; silence() }
    if (what.type === 'meters' && what.counter === counter && chunks.length) Object.assign(chunks.at(-1)!, { peaks: what.peaks ?? {}, reductions: what.reductions ?? {} })
    if (what.type === 'ended') setTimeout(() => { if (what.counter === counter) state(false) }, Math.max(0, next - speaker().currentTime) * 1000)
  }

  return {
    hear,
    player: {
      load() { struck.clear() },  // the server knows the project already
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
      headphones: on => send({ do: 'headphones', on }),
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
      async waveform(at) {
        const r = await fetch(`/api/projects/${id}/waveform?at=${encodeURIComponent(at)}`)
        if (!r.ok) throw new Error(`the server answered ${r.status}`)
        return await r.json() as Waveform
      },
      now,
      peak: at => (playing ? heard()?.peaks[at] : undefined) ?? -Infinity,
      reduction: at => (playing ? heard()?.reductions[at] : undefined) ?? 0,
      close() { silence(); state(false) },
    },
  }
}
