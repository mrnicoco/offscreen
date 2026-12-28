// The sound of the car page. Everything goes through one <audio> element: a phone plays it like music, so it takes the stereo
// way to the car, and the buttons of the steering wheel belong to this page.
import { Meter } from '../../../server/src/loudness.ts'

export const rate = 48000

// Safari can be told what the page does now. "playback" gives the microphone back, and the car returns to stereo.
type Session = { type: string; state?: string }
export const session = (navigator as { audioSession?: Session }).audioSession
export function use(what: 'playback' | 'play-and-record') { if (session) try { session.type = what } catch { /* this browser decides by itself */ } }

// Interleaved stereo as a 24-bit WAV file, `db` louder or quieter.
export function wav(sound: Float32Array, db = 0): Blob {
  const gain = 10 ** (db / 20) * 8388607, bytes = new Uint8Array(44 + sound.length * 3), head = new DataView(bytes.buffer)
  const word = (at: number, s: string) => { for (let i = 0; i < 4; ++i) bytes[at + i] = s.charCodeAt(i) }
  word(0, 'RIFF'); head.setUint32(4, bytes.length - 8, true); word(8, 'WAVE'); word(12, 'fmt ')
  head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 2, true); head.setUint32(24, rate, true)
  head.setUint32(28, rate * 6, true); head.setUint16(32, 6, true); head.setUint16(34, 24, true); word(36, 'data'); head.setUint32(40, sound.length * 3, true)
  for (let i = 0, at = 44; i < sound.length; ++i) {
    const v = Math.round(Math.max(-1, Math.min(1, sound[i]!)) * gain)
    const w = Math.max(-8388608, Math.min(8388607, v))
    bytes[at++] = w; bytes[at++] = w >> 8; bytes[at++] = w >> 16
  }
  return new Blob([bytes], { type: 'audio/wav' })
}

export function loudness(sound: Float32Array): number | null {
  const meter = new Meter()
  for (let i = 0; i < sound.length; i += 2) meter.add(sound[i]!, sound[i + 1]!)
  return meter.result().loudness
}

// How much to turn each one down, so that both are as loud as the quieter one. Louder always seems better otherwise.
export function matched(a: number | null, b: number | null): [number, number] {
  if (a === null || b === null) return [0, 0]
  const low = Math.min(a, b)
  return [low - a, low - b]
}

// Stereo from a function of the time that gives left and right.
export function made(seconds: number, at: (t: number, i: number) => [number, number]): Float32Array {
  const out = new Float32Array(2 * Math.round(seconds * rate))
  for (let i = 0; i < out.length / 2; ++i) { const [l, r] = at(i / rate, i); out[2 * i] = l; out[2 * i + 1] = r }
  return out
}

export class Speaker {
  readonly #audio = new Audio()
  #url = ''
  #done: ((whole: boolean) => void) | undefined

  constructor() {
    this.#audio.preload = 'auto'
    this.#audio.onended = () => this.#finish(true)
    this.#audio.onerror = () => this.#finish(false)
  }
  #finish(whole: boolean) { const done = this.#done; this.#done = undefined; done?.(whole) }

  // The first time has to follow a touch, because phones keep pages silent before that.
  // Gives true if it was played to the end.
  async play(sound: Blob, loop = false): Promise<boolean> {
    this.stop()
    URL.revokeObjectURL(this.#url)
    this.#audio.src = this.#url = URL.createObjectURL(sound)
    this.#audio.loop = loop
    const over = new Promise<boolean>(done => { this.#done = done })
    try { await this.#audio.play() } catch (e) { if ((e as Error).name !== 'AbortError') { this.#finish(false); throw e } }
    return over
  }
  stop() { this.#audio.pause(); this.#finish(false) }
  get now() { return this.#audio.currentTime }
}

export const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
