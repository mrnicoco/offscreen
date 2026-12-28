// A browser that has a project open: it hears it, edits it, and sees the edits of everybody else.
//
// The browser sends JSON:
//   {"do": "play"}, {"do": "pause"}, {"do": "seek", "seconds": 3}
//   {"do": "loop", "from": 4, "to": 8}                       repeats a part without a gap. Without times it ends
//   {"do": "try", "ops": [...]}                              heard by this browser only, until an edit or a try without ops
//   {"do": "listen", "solo": ["boom"], "mute": [...]}        the same for hearing some layers, clips or placements alone
//   {"do": "headphones", "on": true}                         every track from its place around the head, or the stereo mix
//   {"do": "edit", "label": "...", "ops": [...]}, {"do": "undo", "edit": 7, "force": false}, {"do": "restore", "edit": 3}
// and what plugins.ts lists. A "ref" comes back with the answer.
// It receives JSON ("project", "edit", "bakes", "done", "mistake", "meters", "flush", "ended") and sound: a 32-bit counter
// that grows when older sound must be thrown away, the position as a 64-bit float, then 16-bit stereo at 48 kHz, little-endian.
import type { WebSocket } from 'ws'
import * as z from 'zod'
import { apply, Mistake, type Obj, type Op } from './address.ts'
import { Engine } from './engine.ts'
import { glides, heard, type Only } from './heard.ts'
import { bakesOf, carryOut, changes, opening, operation, ref } from './messages.ts'
import { isPicture, isWish, type Line, type Plugins, unpacked, wishes } from './plugins.ts'
import type { Project } from './projects.ts'
import type { Bake, Edit } from './store.ts'

const parts = z.array(z.string()).max(1000).optional()
const wish = z.discriminatedUnion('do', [
  z.object({ do: z.literal('play'), ref }), z.object({ do: z.literal('pause'), ref }),
  z.object({ do: z.literal('seek'), seconds: z.number().min(0), ref }),
  z.object({ do: z.literal('loop'), from: z.number().min(0).default(0), to: z.number().min(0).default(0), ref }),
  z.object({ do: z.literal('try'), ops: z.array(operation).max(10000), ref }),
  z.object({ do: z.literal('listen'), solo: parts, mute: parts, ref }),
  z.object({ do: z.literal('headphones'), on: z.boolean(), ref }),
  ...changes, ...wishes,
])

const rate = 48000, frames = 4800, ahead = 0.5  // seconds of sound kept in the browser, so an edit is heard after about that long

export async function listen(socket: WebSocket, project: Project, program: string, folder: string, plugins: Plugins, pages: Map<Line, string>) {
  const engine = new Engine(program)
  let playing = false, counter = 0, position = 0, sent = 0, began = 0, busy = false, jumps = 0, loop = { from: 0, to: 0 }
  let tried: Op[] = [], only: Only = {}, loaded: Obj | undefined, wanted = false, headphones = false, following: Promise<void> | undefined
  const previews = new Map<string, unknown>()  // the last "ref" for each layer that this browser asked to hear
  const drop = (path: string) => { if (previews.delete(path)) engine.ask({ do: 'piece', layer: path }).catch(failed) }
  const line: Line = { send(m) {  // the engine of this browser plays the pieces of a preview
    if (typeof m === 'string') return void (socket.readyState === socket.OPEN && socket.send(m))
    if (isPicture(m)) return void (socket.readyState === socket.OPEN && socket.send(m))
    const { head, sound } = unpacked(m)
    if (previews.has(head.path) && previews.get(head.path) === head.ref) engine.ask({ do: 'piece', layer: head.path, from: head.from, frames: head.frames }, sound.length ? sound : undefined).catch(failed)
  } }
  const say = (message: object) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message)) }
  const failed = (e: unknown) => { say({ type: 'mistake', message: e instanceof Mistake ? e.message : 'the engine stopped' }); if (!(e instanceof Mistake)) socket.close(1011) }

  // Brings the engine to what this browser should hear now. Knobs glide, and everything else is a new engine that takes over
  // with a short crossfade. While one change is on its way, only the newest of the next ones counts.
  const follow = () => { wanted = true; return (following ??= change().finally(() => { following = undefined })) }
  async function change() {
    while (wanted) {
      wanted = false
      try {
        const next = heard(project.data, tried, only), sets = loaded && glides(loaded, next)
        try { if (sets) { for (const s of sets) await engine.ask({ do: 'set', ...s }); loaded = next; continue } }
        catch (e) { if (!(e instanceof Mistake)) throw e }  // a number that is not a setting, such as a start
        loaded = undefined
        await engine.ask({ do: 'load', project: next, folder, listen: headphones ? 'headphones' : 'stereo' })
        loaded = next
      } catch (e) { failed(e) }
    }
  }

  const onEdit = (edit: Edit) => { say({ type: 'edit', edit }); tried = []; void follow() }
  const onBakes = (bakes: Bake[]) => { say(bakesOf(bakes)); for (const b of bakes) if (b.state === 'ready') drop(b.path); loaded = undefined; void follow() }

  const flush = () => { ++counter; sent = 0; began = performance.now(); say({ type: 'flush', counter, position }) }
  const clock = setInterval(async () => {
    if (!playing || busy || jumps) return
    busy = true
    try {
      while (playing && !jumps && sent - (performance.now() - began) / 1000 < ahead && socket.bufferedAmount < 1 << 20) {
        if (loop.to && Math.abs(position - loop.to) < 1e-6) position = loop.from
        const now = counter, untilTurn = position < loop.to ? Math.round((loop.to - position) * rate) : Infinity
        const { reply, data } = await engine.ask({ do: 'render', frames: Math.max(1, Math.min(frames, untilTurn)) })
        if (now !== counter || jumps) continue  // it was calculated before a jump
        const out = Buffer.alloc(12 + data.length / 2)
        out.writeUInt32LE(counter, 0); out.writeDoubleLE(position, 4)
        for (let i = 0; i < data.length / 4; ++i) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, data.readFloatLE(4 * i))) * 32767), 12 + 2 * i)
        socket.send(out)
        say({ type: 'meters', counter, at: position, peaks: reply.peaks, reductions: reply.reductions ?? {} })
        sent += data.length / 8 / rate; position = Number(reply.position)
        if (position >= Number(reply.length) && untilTurn === Infinity) { playing = false; say({ type: 'ended', counter, position }) }
      }
    } catch (e) { playing = false; failed(e) } finally { busy = false }
  }, 40)

  const close = () => { clearInterval(clock); pages.delete(line); project.off('edit', onEdit); project.off('bakes', onBakes); engine.close() }
  socket.on('close', close)
  socket.on('error', close)
  socket.on('message', async data => {
    let w: z.infer<typeof wish>
    try { w = wish.parse(JSON.parse(String(data))) } catch { return say({ type: 'mistake', message: 'this message was not understood' }) }
    try {
      let result: Obj = {}
      switch (w.do) {
        case 'play': if (!playing) { flush(); playing = true } break
        case 'pause': playing = false; break
        case 'seek':
          ++jumps
          try { position = Number((await engine.ask({ do: 'seek', seconds: w.seconds })).reply.position); flush() } finally { --jumps }
          break
        case 'loop':
          await engine.ask({ do: 'loop', from: w.from, to: w.to })
          loop = { from: Math.round(w.from * 3000) / 3000, to: Math.round(w.to * 3000) / 3000 }  // the engine counts in steps of 16 samples
          break
        case 'try': {
          const draft = structuredClone(project.data)
          for (const op of w.ops) apply(draft, op)  // refuses a wrong address with this message, not later
          tried = w.ops; void follow(); break
        }
        case 'listen': only = { solo: w.solo, mute: w.mute }; void follow(); break
        case 'headphones': if (w.on !== headphones) { headphones = w.on; loaded = undefined; void follow() } break
        default:
          if (isWish(w)) {
            if (w.do === 'render') { drop(w.path); previews.set(w.path, w.ref ?? null) }
            await plugins.asked(project, w, line); break
          }
          result = { edit: (await carryOut(project, 'You', w)).n }
      }
      if (w.do !== 'hand') say({ type: 'done', ref: w.ref, ...result })
    } catch (e) {
      if (!(e instanceof Mistake)) console.error(e)
      say({ type: 'mistake', ref: w.ref, message: e instanceof Mistake ? e.message : 'something went wrong in the server' })
    }
  })
  project.on('edit', onEdit)
  project.on('bakes', onBakes)
  say(opening(project, 'server'))
  if (project.bakes?.length) say(bakesOf(project.bakes))
  pages.set(line, project.id)
  plugins.greet(line)
  await follow()
  void project.recheck().catch(failed)
}
