// Keeps this page in step with the project, also after a tunnel. The page calculates its sound itself, so it only needs the edits.
import { apply } from '../../../server/src/address.ts'
import type { Edit, Op, Project } from '../core/types.ts'

export type Link = { edit(label: string, ops: Op[]): Promise<number>; undo(edit: number): Promise<number>; reached(edit: number): Promise<void>; close(): void }
type Waiting = { done: (edit: number) => void; failed: (e: Error) => void }

export function follow(id: string, changed: (project: Project, edits: Edit[]) => void, online: (on: boolean) => void): Link {
  const asked = new Map<number, Waiting>()
  let socket: WebSocket | undefined, project: Project | undefined, edits: Edit[] = [], closed = false, ref = 0, again: ReturnType<typeof setTimeout> | undefined
  let watchers: (() => void)[] = []

  function open() {
    const mine = socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/live?project=${encodeURIComponent(id)}`)
    mine.binaryType = 'arraybuffer'
    mine.onmessage = ({ data }) => {
      if (typeof data !== 'string') return
      const m = JSON.parse(data)
      if (m.type === 'project') { project = m.project; edits = m.edits; online(true) }
      else if (m.type === 'edit' && project) {
        project = structuredClone(project)
        for (const op of m.edit.ops) apply(project as never, op)
        edits = [...edits, m.edit]
      } else {
        const waiting = asked.get(m.ref)
        if (waiting && (m.type === 'done' || m.type === 'mistake')) { asked.delete(m.ref); if (m.type === 'done') waiting.done(m.edit); else waiting.failed(new Error(m.message)) }
        return
      }
      changed(project!, edits)
      for (const w of watchers) w()
    }
    mine.onclose = () => {
      if (closed) return
      online(false)
      for (const w of asked.values()) w.failed(new Error('la connexion est coupée'))
      asked.clear()
      again = setTimeout(open, 2000)
    }
  }
  const send = (message: object) => new Promise<number>((done, failed) => {
    if (socket?.readyState !== WebSocket.OPEN) return failed(new Error('la connexion est coupée'))
    asked.set(++ref, { done, failed }); socket.send(JSON.stringify({ ...message, ref }))
  })
  // Waits until this page has the project with this edit.
  const reached = (edit: number) => new Promise<void>((done, failed) => {
    const there = () => edits.some(e => e.n >= edit)
    if (there()) return done()
    const stop = () => { clearTimeout(late); watchers = watchers.filter(w => w !== look) }
    const look = () => { if (there()) { stop(); done() } }
    const late = setTimeout(() => { stop(); failed(new Error('la connexion est coupée')) }, 15_000)
    watchers.push(look)
  })
  open()
  return {
    edit: async (label, ops) => { const n = await send({ do: 'edit', label, ops }); await reached(n); return n },
    undo: async edit => { const n = await send({ do: 'undo', edit }); await reached(n); return n },
    reached, close() { closed = true; clearTimeout(again); socket?.close() },
  }
}
