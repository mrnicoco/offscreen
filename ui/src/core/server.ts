// The Offscreen server: its projects, and the live link that keeps this page and everybody else's in step.
import { streamed } from './streamed.ts'
import type { Player, PlayerEvents } from './player.ts'
import type { Bake, Catalogue, Edit, Op, Project } from './types.ts'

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

export type LinkEvents = {
  project(project: Project, edits: Edit[]): void
  edit(edit: Edit): void
  done(ref: number): void               // an edit, undo or restore with this ref is kept
  mistake(message: string, ref?: number): void
  bakes(bakes: Bake[]): void
  baking(key: string, done: number): void  // from 0 to 1, while the studio PC records
  computer(online: boolean): void         // whether the studio PC is there
  lost(): void
}
export type Link = {
  edit(ref: number, label: string, ops: Op[]): void
  undo(ref: number, edit: number): void
  restore(ref: number, edit: number): void
  close(): void
}

export function connect(id: string, events: LinkEvents & PlayerEvents): { link: Link; player: Player } {
  const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/live?project=${encodeURIComponent(id)}`)
  socket.binaryType = 'arraybuffer'
  let closed = false
  const send = (message: object) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)) }
  const { player, hear } = streamed(id, send, events)

  socket.onclose = () => { player.close(); if (!closed) events.lost() }
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return hear(data)
    const m = JSON.parse(data)
    switch (m.type) {
      case 'project': return events.project(m.project, m.edits)
      case 'edit': return events.edit(m.edit)
      case 'done': return m.ref === undefined ? undefined : events.done(m.ref)
      case 'mistake': return events.mistake(m.message, m.ref)
      case 'bakes': return events.bakes(m.bakes)
      case 'baking': return events.baking(m.key, m.done)
      case 'plugins': return events.computer(m.online === true)
      default: return hear(m)
    }
  }
  return {
    player,
    link: {
      edit: (ref, label, ops) => send({ do: 'edit', ref, label, ops }),
      undo: (ref, edit) => send({ do: 'undo', ref, edit }),
      restore: (ref, edit) => send({ do: 'restore', ref, edit }),
      close() { closed = true; player.close(); socket.close() },
    },
  }
}
