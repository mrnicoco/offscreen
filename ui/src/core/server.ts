// The Offscreen server: its projects, and the live link that keeps this page and everybody else's in step.
import type { Player, PlayerEvents } from './player.ts'
import { streamed } from './streamed.ts'
import type { Catalogue, Edit, Op, Project } from './types.ts'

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

// The recording of a layer that plays a plugin of another computer.
export type Bake = { path: string; key: string; state: 'ready' | 'old' | 'missing' }
export type LinkEvents = PlayerEvents & {
  bakes(bakes: Bake[]): void
  player(player: Player): void          // comes first, and again after a lost connection
  project(project: Project, edits: Edit[]): void
  edit(edit: Edit): void
  done(ref: number): void               // an edit, undo or restore with this ref is kept
  mistake(message: string, ref?: number): void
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

// The server says who calculates the sound: itself, or the engine inside this page. That one plays on when the connection is lost.
let inside: { id: string; player: Player } | undefined
async function playerInside(id: string, events: PlayerEvents): Promise<Player> {
  if (inside?.id === id) return inside.player
  inside?.player.close()
  const { Player } = await import('../../../engine/browser/player.ts')
  inside = { id, player: new Player(`/files/${id}/`, { ...events, ended() {} }) as Player }
  return inside.player
}

export function connect(id: string, events: LinkEvents): Link {
  const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/live?project=${encodeURIComponent(id)}`)
  socket.binaryType = 'arraybuffer'
  let closed = false, stream: ReturnType<typeof streamed> | undefined, ready: Promise<void> | undefined
  const send = (message: object) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)) }

  function read(m: any) {
    switch (m.type) {
      case 'project': return events.project(m.project, m.edits)
      case 'edit': return events.edit(m.edit)
      case 'bakes': return events.bakes(m.bakes)
      case 'done': return m.ref === undefined ? undefined : events.done(m.ref)
      case 'mistake': return events.mistake(m.message, m.ref)
      case 'baking': return events.baking(m.key, m.done)
      case 'plugins': return events.computer(m.online === true)
      default: return stream?.hear(m)
    }
  }
  async function choose(sound: unknown) {
    if (sound === 'browser') events.player(await playerInside(id, events))
    else { stream = streamed(id, send, events); events.player(stream.player) }
  }

  socket.onclose = () => { stream?.player.close(); if (!closed) events.lost() }
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return stream?.hear(data)
    const m = JSON.parse(data)
    if (m.type === 'project') ready = choose(import.meta.env.DEV && new URLSearchParams(location.search).get('sound') || m.sound).catch(e => events.mistake(e.message))
    // Everything after the first message waits for the player, and stays in order.
    if (stream) read(m); else void ready?.then(() => { if (!closed) read(m) })
  }
  return {
    edit: (ref, label, ops) => send({ do: 'edit', ref, label, ops }),
    undo: (ref, edit) => send({ do: 'undo', ref, edit }),
    restore: (ref, edit) => send({ do: 'restore', ref, edit }),
    close() {
      closed = true
      stream?.player.close(); socket.close()
      if (inside?.id === id) { inside.player.close(); inside = undefined }
    },
  }
}
