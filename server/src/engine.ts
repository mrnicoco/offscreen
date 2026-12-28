// Runs the engine, a separate program, and speaks to it through its standard input and output.
import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { Mistake, type Obj } from './address.ts'

export type Answer = { reply: Obj; data: Buffer }  // sound is 32-bit float stereo at 48 kHz
type Waiting = { done: (a: Answer) => void; fail: (e: Error) => void }

export class Engine {
  #program: string
  #threads: number
  #process: ChildProcessWithoutNullStreams | undefined
  #waiting: Waiting[] = []
  #parts: Buffer[] = []
  #size = 0

  constructor(program: string, threads = 0) { this.#program = program; this.#threads = threads }

  // Answers arrive in the order of the questions. A mistake in a project becomes an error with the engine's explanation.
  ask(command: Obj, data?: Uint8Array): Promise<Answer> {
    const process = this.#process ?? this.#start()
    return new Promise((done, fail) => {
      this.#waiting.push({ done, fail })
      process.stdin.write(JSON.stringify(data ? { ...command, bytes: data.length } : command) + '\n')
      if (data) process.stdin.write(data)
    })
  }

  close() { this.#process?.kill() }

  #start() {
    const child = spawn(this.#program, ['live', '--threads', String(this.#threads)])
    const lost = (why: string) => {
      if (this.#process !== child) return
      this.#process = undefined
      this.#parts = []; this.#size = 0
      for (const w of this.#waiting.splice(0)) w.fail(new Error(`the engine stopped (${why})`))
    }
    child.on('error', e => lost(e.message))
    child.on('exit', (code, signal) => lost(String(signal ?? code)))
    child.stdin.on('error', () => {})  // the exit tells more
    child.stderr.on('data', d => process.stderr.write(d))
    child.stdout.on('data', (d: Buffer) => { this.#parts.push(d); this.#size += d.length; this.#read() })
    return (this.#process = child)
  }

  #read() {
    while (this.#size >= 8) {
      const all = this.#parts.length === 1 ? this.#parts[0] : Buffer.concat(this.#parts)
      this.#parts = [all]
      const text = all.readUInt32LE(0)
      if (all.length < 8 + text) return
      const end = 8 + text + all.readUInt32LE(4 + text)
      if (all.length < end) return
      this.#parts = [all.subarray(end)]
      this.#size -= end
      const reply = JSON.parse(all.toString('utf8', 4, 4 + text)) as Obj
      const waiting = this.#waiting.shift()
      if (reply.error !== undefined) waiting?.fail(new Mistake(String(reply.error)))
      else waiting?.done({ reply, data: all.subarray(8 + text, end) })
    }
  }
}

const run = promisify(execFile)

// Runs one of the engine's commands to its end, and returns what it printed.
export async function command(program: string, args: string[]): Promise<string> {
  try { return (await run(program, args, { maxBuffer: 64 << 20 })).stdout }
  catch (e) {
    const message = String((e as { stderr?: string }).stderr ?? '').trim()
    throw message ? new Mistake(message.replace(/^offscreen: /, '')) : e
  }
}
