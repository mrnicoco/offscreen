// A browser that has a project open: it hears it, edits it, and sees the edits of everybody else.
//
// The browser sends JSON: {"do": "play" | "pause"}, {"do": "seek", "seconds": 3}, {"do": "try", "at": "boom/level_db", "value": -6}
// (heard at once by this browser, not kept), {"do": "edit", "label": "...", "ops": [...]}, {"do": "undo", "edit": 7, "force": false}
// and {"do": "restore", "edit": 3}. A "ref" comes back with the answer.
// It receives JSON ("project", "edit", "done", "mistake", "meters", "flush", "ended") and sound: a 32-bit counter that
// grows when older sound must be thrown away, the position as a 64-bit float, then 16-bit stereo at 48 kHz, little-endian.
import type { WebSocket } from 'ws'
import * as z from 'zod'
import { Mistake, type Obj } from './address.ts'
import { Engine } from './engine.ts'
import type { Edit, Project } from './projects.ts'

const json: z.ZodType<any> = z.json()
export const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('set'), at: z.string(), value: json }),
  z.strictObject({ op: z.literal('unset'), at: z.string() }),
  z.strictObject({ op: z.literal('add'), to: z.string(), item: z.record(z.string(), json), before: z.string().optional() }),
  z.strictObject({ op: z.literal('remove'), at: z.string() }),
  z.strictObject({ op: z.literal('move'), at: z.string(), to: z.string(), before: z.string().optional() }),
])
const ref = z.union([z.string(), z.number()]).optional()
const wish = z.discriminatedUnion('do', [
  z.object({ do: z.literal('play'), ref }), z.object({ do: z.literal('pause'), ref }),
  z.object({ do: z.literal('seek'), seconds: z.number().min(0), ref }),
  z.object({ do: z.literal('try'), at: z.string(), value: z.number(), ref }),
  z.object({ do: z.literal('edit'), label: z.string().max(200), ops: z.array(operation).min(1).max(10000), ref }),
  z.object({ do: z.literal('undo'), edit: z.number(), force: z.boolean().optional(), ref }),
  z.object({ do: z.literal('restore'), edit: z.number(), ref }),
])

const frames = 4800, ahead = 0.5  // seconds of sound kept in the browser, so an edit is heard after about that long

export async function listen(socket: WebSocket, project: Project, program: string) {
  const engine = new Engine(program)
  let playing = false, counter = 0, position = 0, sent = 0, began = 0, busy = false
  const say = (message: object) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message)) }
  const load = () => engine.ask({ do: 'load', project: project.data, folder: project.folder })

  const onEdit = async (edit: Edit) => {
    say({ type: 'edit', edit })
    try {  // knobs glide, and everything else is a new engine that takes over with a short crossfade
      for (const op of edit.ops) {
        if (op.op !== 'set' || typeof op.value !== 'number') { await load(); return }
        await engine.ask({ do: 'set', path: op.at, value: op.value })
      }
    } catch { await load().catch(failed) }
  }
  const failed = (e: unknown) => { say({ type: 'mistake', message: e instanceof Mistake ? e.message : 'the engine stopped' }); if (!(e instanceof Mistake)) socket.close(1011) }

  const flush = () => { ++counter; sent = 0; began = performance.now(); say({ type: 'flush', counter, position }) }
  const clock = setInterval(async () => {
    if (!playing || busy) return
    busy = true
    try {
      while (playing && sent - (performance.now() - began) / 1000 < ahead && socket.bufferedAmount < 1 << 20) {
        const now = counter
        const { reply, sound } = await engine.ask({ do: 'render', frames })
        if (now !== counter) continue  // it was calculated before a jump
        const out = Buffer.alloc(12 + sound.length / 2)
        out.writeUInt32LE(counter, 0); out.writeDoubleLE(Number(reply.from), 4)
        for (let i = 0; i < sound.length / 4; ++i) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sound.readFloatLE(4 * i))) * 32767), 12 + 2 * i)
        socket.send(out)
        say({ type: 'meters', counter, at: reply.from, peaks: reply.peaks })
        sent += frames / 48000; position = Number(reply.position)
        if (position >= Number(reply.length)) { playing = false; say({ type: 'ended', counter, position }) }
      }
    } catch (e) { playing = false; failed(e) } finally { busy = false }
  }, 40)

  const close = () => { clearInterval(clock); project.off('edit', onEdit); engine.close() }
  socket.on('close', close)
  socket.on('error', close)
  socket.on('message', async data => {
    let w: z.infer<typeof wish>
    try { w = wish.parse(JSON.parse(String(data))) } catch { return say({ type: 'mistake', message: 'this message was not understood' }) }
    try {
      let result: Obj = {}
      if (w.do === 'play') { if (!playing) { flush(); playing = true } }
      else if (w.do === 'pause') playing = false
      else if (w.do === 'seek') { position = Number((await engine.ask({ do: 'seek', seconds: w.seconds })).reply.position); flush() }
      else if (w.do === 'try') await engine.ask({ do: 'set', path: w.at, value: w.value })
      else {
        const by = 'You'
        const edit = w.do === 'edit' ? await project.edit(by, w.label, w.ops) : w.do === 'undo' ? await project.undo(by, w.edit, w.force) : await project.restore(by, w.edit)
        result = { edit: edit.n }
      }
      say({ type: 'done', ref: w.ref, ...result })
    } catch (e) {
      if (!(e instanceof Mistake)) console.error(e)
      say({ type: 'mistake', ref: w.ref, message: e instanceof Mistake ? e.message : 'something went wrong in the server' })
    }
  })
  project.on('edit', onEdit)
  say({ type: 'project', id: project.id, project: project.data, edits: project.edits.slice(-200).map(({ n, at, by, label, undoes }) => ({ n, at, by, label, undoes })) })
  await load().catch(failed)
}
