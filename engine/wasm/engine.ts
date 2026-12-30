// The engine as an object: the commands of src/live.h, answered at once.
// @ts-ignore: made by build.sh
import create from './dist/offscreen.js'

type Obj = { [key: string]: unknown }
type Module = { HEAPU8: Uint8Array; _malloc(n: number): number; _free(p: number): void; _ask(c: number, cn: number, d: number, dn: number): void
  _replyAt(): number; _replySize(): number; _resultAt(): number; _resultSize(): number }

export class EngineMistake extends Error {}  // something in the project or the command, explained for a person

export class Engine {
  #m: Module
  private constructor(m: Module) { this.#m = m }

  // `options` go to Emscripten: `instantiateWasm` for a module that is compiled already, or `locateFile` for its address.
  static async start(options: object = {}): Promise<Engine> { return new Engine(await create(options) as Module) }

  ask(command: Obj, data?: Uint8Array): { reply: any; data: Uint8Array } {
    const reply = this.#call(command, data), at = this.#m._resultAt()
    return { reply, data: this.#m.HEAPU8.slice(at, at + this.#m._resultSize()) }  // a copy, because the memory moves
  }

  #call(command: Obj, data: Uint8Array = new Uint8Array(0)): any {
    const m = this.#m, text = new TextEncoder().encode(JSON.stringify(command))
    const at = m._malloc(text.length + data.length + 1)
    m.HEAPU8.set(text, at); m.HEAPU8.set(data, at + text.length)
    try { m._ask(at, text.length, at + text.length, data.length) } finally { m._free(at) }
    const from = m._replyAt(), reply = JSON.parse(new TextDecoder().decode(m.HEAPU8.slice(from, from + m._replySize())))
    if (reply.error !== undefined) throw new EngineMistake(reply.error)
    return reply
  }

  // 32-bit float stereo at 48 kHz, left and right in turns.
  sound(command: Obj): { reply: any; sound: Float32Array } {
    const { reply, data } = this.ask(command)
    return { reply, sound: new Float32Array(data.buffer, 0, data.length / 4) }
  }

  // The same without a copy, for a long render where memory is short. The sound is only there until the next command.
  passing(command: Obj): Float32Array {
    this.#call(command)
    const at = this.#m._resultAt(), size = this.#m._resultSize()
    return at % 4 ? new Float32Array(this.#m.HEAPU8.slice(at, at + size).buffer) : new Float32Array(this.#m.HEAPU8.buffer, at, size / 4)
  }
}
