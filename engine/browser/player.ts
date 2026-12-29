// Plays a project inside a web page. The engine runs in the background, so the page stays smooth and the sound has no gaps.
// play, pause and seek must follow a click or a key the first time, because browsers keep pages silent before that.
import type { Obj, Op } from '../../server/src/address.ts'
import { heard, type Only } from '../../server/src/heard.ts'
import type { Measure } from '../../server/src/loudness.ts'
import type { Answer, Order } from './worker.ts'

export type PlayerEvents = {
  playing(on: boolean): void
  ended(): void                          // the film is over. `playing(false)` comes first
  mistake(message: string): void         // the sound before the mistake goes on
}
export type Waveform = { rate: number; peaks: number[] }  // from 0 to 1, from second 0 of the layer
type Heard = { jump: number; time: number; seconds: number; from: number; peaks: Record<string, number>; reductions: Record<string, number>; last: boolean }

const rate = 48000

export class Player {
  readonly #context = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' })
  readonly #events: PlayerEvents
  readonly #files: string
  readonly #band = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })     // plays
  readonly #helper = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })   // calculates single sounds and waveforms
  readonly #speaker: Promise<AudioWorkletNode>
  #node: AudioWorkletNode | undefined
  #project: Obj | undefined
  #tried: Op[] = []
  #only: Only = {}
  #headphones = false
  #loop: { from: number; to: number } | null = null
  #playing = false
  #position = 0
  #length = 0
  #jump = 0
  #heard: Heard[] = []
  #ending: ReturnType<typeof setTimeout> | undefined
  #ref = 0
  readonly #asked = new Map<number, { done: (a: Answer) => void; failed: (e: Error) => void }>()
  readonly #struck = new Map<string, Promise<AudioBuffer>>()

  // `files` is the address of the project's files, such as "/files/orbit/".
  constructor(files: string, events: PlayerEvents) {
    this.#events = events
    this.#files = new URL(files, location.href).href
    const { port1, port2 } = new MessageChannel()
    this.#order(this.#band, { do: 'start', files: this.#files, speaker: port1 }, [port1])
    this.#order(this.#helper, { do: 'start', files: this.#files })
    this.#band.onmessage = ({ data }: MessageEvent<Answer>) => events.mistake(data.mistake!)
    this.#helper.onmessage = ({ data }: MessageEvent<Answer>) => {
      const asked = this.#asked.get(data.ref!)
      if (!asked) return  // a mistake in the project, which the other one tells too
      this.#asked.delete(data.ref!)
      if (data.mistake !== undefined) asked.failed(new Error(data.mistake))
      else asked.done(data)
    }
    this.#band.onerror = this.#helper.onerror = e => events.mistake(`the sound engine did not start: ${e.message ?? 'reload the page'}`)
    this.#speaker = this.#context.audioWorklet.addModule(new URL('./speaker.js', import.meta.url)).then(() => {
      const node = new AudioWorkletNode(this.#context, 'speaker', { numberOfInputs: 0, outputChannelCount: [2] })
      node.port.onmessage = ({ data }: MessageEvent<Heard>) => this.#hear(data)
      node.port.postMessage({ worker: port2 }, [port2])
      node.port.postMessage({ jump: this.#jump })
      node.connect(this.#context.destination)
      return (this.#node = node)
    })
    this.#speaker.catch(e => events.mistake(`this browser can't play the sound: ${e.message}`))
  }

  #order(to: Worker, order: Order, move: Transferable[] = []) { to.postMessage(order, move) }

  // The project after each edit, also while it plays. Numbers glide, and everything else fades over.
  load(project: Obj) { this.#project = project; this.#length = Number(project.length_seconds); this.#tried = []; this.#send(true) }
  // Heard by this person only, until the next load or a try without operations.
  try(ops: Op[]) { this.#tried = ops; this.#send(true) }
  listen(only: Only) { this.#only = only; this.#send(false) }
  // Puts every track at its place around the head, or plays the stereo mix.
  headphones(on: boolean) { this.#headphones = on; this.#send(false) }
  // A plugin layer has a new recording.
  baked() { this.#struck.clear(); for (const w of [this.#band, this.#helper]) this.#order(w, { do: 'baked' }) }

  // What the other computer plays right now, before its bake is finished: float stereo, or nothing for silence, from a sample
  // that counts from the start of the layer. It is heard instead of the bake until `dropPieces`.
  piece(layer: string, from: number, frames: number, sound?: Float32Array) { this.#order(this.#band, { do: 'piece', layer, from, frames, ...(sound ? { sound } : {}) }) }
  dropPieces(layer: string) { this.#order(this.#band, { do: 'piece', layer }) }

  #send(helperToo: boolean) {
    if (!this.#project) return
    try {
      this.#order(this.#band, { do: 'load', project: heard(this.#project, this.#tried, this.#only), headphones: this.#headphones })
      if (helperToo) { this.#struck.clear(); this.#order(this.#helper, { do: 'load', project: heard(this.#project, this.#tried, {}), headphones: false }) }
    } catch (e) { this.#events.mistake((e as Error).message) }
  }

  play() {
    void this.#context.resume()
    if (this.#playing) return
    if (!this.#loop && this.#length && this.#position >= this.#length - 0.01) this.#position = 0
    this.#state(true); this.#go(this.#position)
  }
  pause() { if (this.#playing) { const at = this.now(); this.#state(false); this.#go(at) } }
  seek(seconds: number) { this.#go(Math.max(0, seconds)) }
  loop(range: { from: number; to: number } | null) { this.#loop = range; this.#order(this.#band, { do: 'loop', from: range?.from ?? 0, to: range?.to ?? 0 }) }

  #state(on: boolean) { if (on !== this.#playing) { this.#playing = on; this.#events.playing(on) } }
  #go(seconds: number) {
    clearTimeout(this.#ending)
    this.#position = seconds; this.#heard = []; ++this.#jump
    this.#node?.port.postMessage({ jump: this.#jump })
    this.#order(this.#band, { do: 'play', on: this.#playing, seconds, jump: this.#jump })
  }

  #hear(piece: Heard) {
    if (piece.jump !== this.#jump) return
    this.#heard.push(piece)
    if (piece.last) this.#ending = setTimeout(() => {
      this.#position = this.#length; this.#heard = []
      this.#state(false); this.#events.ended()
    }, (piece.time + piece.seconds - this.#clock()) * 1000)
  }

  // The time of what leaves the headphones now. Bluetooth is often 0.2 seconds late.
  #clock() { return this.#context.currentTime - (this.#context.outputLatency || this.#context.baseLatency || 0) }
  #current(): Heard | undefined {
    const t = this.#clock()
    while (this.#heard.length > 1 && this.#heard[1]!.time <= t) this.#heard.shift()
    return this.#heard[0]?.time! <= t ? this.#heard[0] : undefined
  }
  // The moment of the film that is heard.
  now(): number {
    const c = this.#playing ? this.#current() : undefined
    return c ? (this.#position = c.from + Math.min(c.seconds, this.#clock() - c.time)) : this.#position
  }
  peak(at: string): number { return (this.#playing && this.#current()?.peaks[at]) || -Infinity }  // dB
  reduction(at: string): number { return (this.#playing && this.#current()?.reductions[at]) || 0 }  // dB, 0 or below

  #ask(order: { do: 'sound'; at: string; pitch: number; velocity: number; seconds: number } | { do: 'waveform'; at: string }) {
    const ref = ++this.#ref
    return new Promise<Answer>((done, failed) => { this.#asked.set(ref, { done, failed }); this.#order(this.#helper, { ...order, ref }) })
  }
  // The layer after its effects and before its level, without clips.
  async waveform(at: string): Promise<Waveform> { return (await this.#ask({ do: 'waveform', at })).waveform! }

  // Writes a part of the film as a WAV file, with a worker of its own. `told` hears how far it is, from 0 to 1.
  async write({ from = 0, to = this.#length, headphones = false }: { from?: number; to?: number; headphones?: boolean }, told: (done: number) => void = () => {}): Promise<{ file: Blob; measured: Measure }> {
    const writer = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    try {
      return await new Promise((done, failed) => {
        writer.onmessage = ({ data }: MessageEvent<Answer>) => { if (data.mistake !== undefined) failed(new Error(data.mistake)); else if (data.file) done({ file: data.file, measured: data.measured! }); else told(data.written ?? 0) }
        writer.onerror = e => failed(new Error(e.message || 'this computer has too little memory for it'))
        this.#order(writer, { do: 'write', files: this.#files, project: this.#project!, from, to, headphones })
      })
    } finally { writer.terminate() }
  }

  // Plays one drum pad, key or layer at once, and returns how to let go.
  strike(at: string, pitch: number, velocity = 0.8, seconds = 2): () => void {
    const audio = this.#context, out = new GainNode(audio), name = JSON.stringify([at, pitch, velocity = Math.round(velocity * 20) / 20, seconds])
    void audio.resume()
    out.connect(audio.destination)
    let sound = this.#struck.get(name), node: AudioBufferSourceNode | undefined, over = false
    if (!sound) {
      sound = this.#ask({ do: 'sound', at, pitch, velocity, seconds }).then(({ sound: samples }) => {
        const frames = samples!.length / 2, buffer = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: rate })
        for (const side of [0, 1]) { const to = buffer.getChannelData(side); for (let i = 0; i < frames; ++i) to[i] = samples![2 * i + side]! }
        return buffer
      })
      this.#struck.set(name, sound)
    }
    sound.then(buffer => { if (over) return; node = new AudioBufferSourceNode(audio, { buffer }); node.connect(out); node.start() },
      e => { this.#struck.delete(name); this.#events.mistake(e.message) })
    return () => { over = true; out.gain.setTargetAtTime(0, audio.currentTime, 0.04); node?.stop(audio.currentTime + 0.3) }
  }

  close() { clearTimeout(this.#ending); this.#heard = []; this.#playing = false; this.#band.terminate(); this.#helper.terminate(); void this.#context.close() }
}
