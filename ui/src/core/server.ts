// The Offscreen server: its projects, and the live link that keeps this page and everybody else's in step.
import type { Player, PlayerEvents } from './player.ts'
import { streamed } from './streamed.ts'
import type { Catalogue, Edit, Op, Parameter, Plugin, Project, Update } from './types.ts'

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
  computer(online: boolean, searching: boolean, scan: Scan | null, name?: string, plugins?: Plugin[], shows?: boolean, version?: string, update?: Update, live?: boolean): void  // whether the studio PC is there, and what it has, if the server knows it by now
  scanning(scan: Scan): void
  described(plugin: string, from: number, parameters: Parameter[]): void
  window(at: string, open: boolean): void
  line(news: LineNews): void
  changed(path: string, at: string, moved: Record<string, number>): void  // somebody turns a knob in the window of a plugin
  piece(head: Piece, sound: Float32Array | undefined): void
  picture(head: Picture, files: Uint8Array<ArrayBuffer>): void  // of the window of a plugin
  trouble(message: string, path?: string): void
  lost(): void
}
export type Scan = { done: number; of: number; name: string }  // files that a search for plugins opens. `name` is the present one
export type Piece = { path: string; ref: number | null; from: number; frames: number }
// What changed in a window. The files of the parts follow each other. `whole` starts afresh, and otherwise the numbers have no gap.
export type Area = { id: number; x: number; y: number; wide: number; high: number }
export type Picture = { at: string; n: number; whole: boolean; panes: Area[]; parts: (Area & { size: number })[] }
// What the person does there, in the pixels of the studio PC. `keys` are held: 1 for Shift, 2 for Control, 4 for Alt.
export type HandEvent = { do: 'move'; x: number; y: number; keys: number } | { do: 'down'; x: number; y: number; button: number; keys: number } | { do: 'up'; button: number }
  | { do: 'wheel'; x: number; y: number; across: number; down: number; keys: number } | { do: 'key'; key: string; keys: number }
export type Hand = { seen?: number; whole?: boolean; over?: boolean; events?: HandEvent[] }
// What server/src/plugins.ts does for a page.
export type Wish = { do: 'window'; at: string; open: boolean } | { do: 'render'; path: string; from: number; to: number } | { do: 'live'; path: string; line: string; offer: string } | { do: 'live'; path: string; line: string; over: true } | { do: 'describe'; plugin: string } | { do: 'scan' } | { do: 'update' }
/** Of a direct line between this page and the studio PC. */
export type LineNews = { line: string; answer?: string; over?: boolean; why?: string }
export type Link = {
  ask(ref: number, wish: Wish): void
  hand(at: string, hand: Hand): void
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
      case 'plugins': return events.computer(m.online === true, m.searching === true, m.scan ?? null, m.computer, m.plugins, m.shows, m.version, m.update, m.live)
      case 'scanning': return events.scanning({ done: m.done, of: m.of, name: m.name })
      case 'described': return events.described(m.plugin, m.from, m.parameters)
      case 'window': return events.window(m.at, m.open)
      case 'live': return events.line(m)
      case 'changed': return events.changed(m.path, m.at, m.moved)
      case 'trouble': return events.trouble(m.message, m.path)
      default: return stream?.hear(m)
    }
  }
  async function choose(sound: unknown) {
    if (sound === 'browser') events.player(await playerInside(id, events))
    else { stream = streamed(id, send, events); events.player(stream.player) }
  }

  // A PC that loses its power or its network says nothing, so the server only notices when a page asks.
  const askForPc = () => { if (!document.hidden) send({ do: 'plugins' }) }, asking = setInterval(askForPc, 45_000)
  document.addEventListener('visibilitychange', askForPc)
  const quiet = () => { clearInterval(asking); document.removeEventListener('visibilitychange', askForPc) }

  socket.onclose = () => { quiet(); stream?.player.close(); if (!closed) events.lost() }
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') {
      const mark = new DataView(data)
      if (mark.getUint32(0, true) === 0xffffffff) { const start = 8 + mark.getUint32(4, true); return events.picture(JSON.parse(new TextDecoder().decode(new Uint8Array(data, 8, start - 8))), new Uint8Array(data, start)) }
      if (stream) return stream.hear(data)
      const size = new DataView(data).getUint32(0, true), sound = data.slice(4 + size)
      return events.piece(JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size))), sound.byteLength ? new Float32Array(sound) : undefined)
    }
    const m = JSON.parse(data)
    if (m.type === 'project') ready = choose(import.meta.env.DEV && new URLSearchParams(location.search).get('sound') || m.sound).catch(e => events.mistake(e.message))
    // Everything after the first message waits for the player, and stays in order.
    if (stream) read(m); else void ready?.then(() => { if (!closed) read(m) })
  }
  return {
    ask: (ref, wish) => send({ ...wish, ref }),
    hand: (at, hand) => send({ do: 'hand', at, ...hand }),
    edit: (ref, label, ops) => send({ do: 'edit', ref, label, ops }),
    undo: (ref, edit) => send({ do: 'undo', ref, edit }),
    restore: (ref, edit) => send({ do: 'restore', ref, edit }),
    close() {
      closed = true
      quiet(); stream?.player.close(); socket.close()
      if (inside?.id === id) { inside.player.close(); inside = undefined }
    },
  }
}
