// The computer that plays plugins (see plugin-host/PROTOCOL.md): gives it the jobs of all projects, and brings its bakes,
// its previews and the knobs that are turned in the windows of the plugins into the projects.
//
// On Cloudflare, this object can be forgotten between two messages while the connections stay open. So it keeps nothing
// that it can't ask for again: a job that is sent twice changes nothing.
//
// A page sends JSON:
//   {"do": "window", "at": "strings/source/synth", "open": true}     on the screen of the other computer
//   {"do": "render", "path": "strings/source", "ref": 7, "from": 480000, "to": 960000}
//                                                        in samples from the start of the layer. Pieces come back
//   {"do": "hand", "at": "strings/source/synth", "seen": 12, "whole": true, "over": true, "events": [...]}
//                                                        while a page shows such a window: see plugin-host/PROTOCOL.md
//   {"do": "describe", "plugin": "<class>"}, {"do": "scan"}, {"do": "plugins"}
// All pages receive "plugins" (on opening, too), "scanning" (how far a search for plugins is) and "described". The pages of a project receive "baking", "window",
// "changed", "trouble" and pieces: the size of the JSON as a 32-bit little-endian integer,
// {"type": "piece", "path", "ref", "from", "frames", "end"} and 32-bit float stereo. No sound means silence. The picture of a
// window has the same form behind four bytes of 255: {"type": "picture", "at", "n", "whole", "panes", "parts"} and the files.
import * as z from 'zod'
import { isObj, type Json, Mistake, type Obj, type Op, read } from './address.ts'
import { ref } from './messages.ts'
import type { Project, Projects } from './projects.ts'
import type { Bake } from './store.ts'

export type Line = { send(data: string | Uint8Array<ArrayBuffer>): void }
export type Lines = {
  computer(): Line | undefined       // the newest connection of a plugin program
  pages(project?: string): Line[]    // of one project, or all
}

const place = z.number().min(-1e5).max(1e5), held = z.number().int().min(0).max(7).default(0), button = z.number().int().min(0).max(2)
const event = z.discriminatedUnion('do', [
  z.object({ do: z.literal('move'), x: place, y: place, keys: held }),
  z.object({ do: z.literal('down'), x: place, y: place, button, keys: held }),
  z.object({ do: z.literal('up'), button }),
  z.object({ do: z.literal('wheel'), x: place, y: place, across: z.number().min(-50).max(50), down: z.number().min(-50).max(50), keys: held }),
  z.object({ do: z.literal('key'), key: z.string().min(1).max(20), keys: held }),
])
const sample = z.number().int().min(0)
export const wishes = [
  z.object({ do: z.literal('window'), at: z.string(), open: z.boolean(), ref }),
  z.object({ do: z.literal('hand'), at: z.string(), seen: sample.optional(), whole: z.boolean().optional(), over: z.boolean().optional(), events: z.array(event).max(500).optional(), ref }),
  z.object({ do: z.literal('render'), path: z.string(), from: sample, to: sample, ref }),
  z.object({ do: z.literal('describe'), plugin: z.string().regex(/^[0-9A-Fa-f]{32}$/), ref }),
  z.object({ do: z.literal('scan'), ref }), z.object({ do: z.literal('plugins'), ref }),
] as const
const wish = z.discriminatedUnion('do', [...wishes])
export type Wish = z.infer<typeof wish>
export const isWish = (w: { do: string }): w is Wish => wishes.some(x => x.shape.do.value === w.do)

const layer = z.string(), project = z.string(), key = z.string().regex(/^[0-9a-f]{32}$/), list = z.array(z.record(z.string(), z.json()))
const about = { computer: z.string(), shows: z.boolean().default(false), version: z.string().max(100).default(''), plugins: list }  // an older program can't show its windows elsewhere
const news = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), protocol: z.number(), ...about }),
  z.object({ type: z.literal('plugins'), ...about }), z.object({ type: z.literal('ready'), ...about }),
  z.object({ type: z.literal('scanning'), done: z.number(), of: z.number(), name: z.string() }),
  z.object({ type: z.literal('described'), plugin: z.string(), from: z.number(), of: z.number(), parameters: list }),
  z.object({ type: z.literal('baking'), layer, project, key, done: z.number() }),
  z.object({ type: z.literal('baked'), layer, project, key }),
  z.object({ type: z.literal('window'), layer, at: z.string(), open: z.boolean() }),
  z.object({ type: z.literal('changed'), layer, project, at: z.string(), moved: z.record(z.string().regex(/^\d+$/), z.number()), holding: z.boolean(),
    state: z.string().regex(/^plugins\/[0-9a-f]{64}\.vstpreset$/).optional() }),
  z.object({ type: z.literal('problem'), layer: layer.optional(), message: z.string(), crashed: z.boolean().optional() }),
])
const pieceHead = z.object({ type: z.literal('piece'), layer, ref, from: z.number(), frames: z.number(), end: z.boolean() })
const area = { id: z.number(), x: z.number(), y: z.number(), wide: z.number(), high: z.number() }
const pictureHead = z.object({ type: z.literal('picture'), layer, at: z.string(), n: z.number(), whole: z.boolean(), panes: z.array(z.object(area)), parts: z.array(z.object({ ...area, size: z.number() })) })

export const silence = 60_000  // milliseconds without a "ping", after which a computer sleeps or lost its network
const offline = 'the computer with the plugins is not connected'
const quiet = 3  // seconds without a change, before a layer that has an older bake gets a new one

// A layer is called "<project>:<path>", and "<project>:<path>#2" if the same place plays in a second way.
const inLayer = (name: string) => { const [, project, path] = /^([^:]*):(.*?)(?:#\d+)?$/s.exec(name) ?? []; return { project: project ?? '', path: path ?? '' } }
const usesPlugins = (x: Json): boolean => Array.isArray(x) ? x.some(usesPlugins) : isObj(x) && (x.type === 'plugin' || Object.values(x).some(usesPlugins))

const pictureMark = 0xffffffff
export const isPicture = (m: Uint8Array<ArrayBuffer>) => new DataView(m.buffer, m.byteOffset).getUint32(0, true) === pictureMark
export function unpacked(piece: Uint8Array<ArrayBuffer>) {
  const size = new DataView(piece.buffer, piece.byteOffset).getUint32(0, true)
  return { head: JSON.parse(new TextDecoder().decode(piece.subarray(4, 4 + size))), sound: piece.subarray(4 + size) }
}

// The addresses of the plugins in the chain of a job, which leaves out those that are bypassed.
function places(data: Obj, path: string): string[] {
  const plugins = (read(data, path) as Obj).plugins as Obj[]
  return plugins.filter(p => p.bypass !== true).map(p => `${path}/${p.id}`)
}

export class Plugins {
  #projects: Projects
  #lines: Lines
  #scan: { done: number; of: number; name: string } | undefined  // how far the search for plugins is
  #known: { computer: string; shows: boolean; version: string; searching: boolean; plugins: Obj[] } | undefined
  #missed = false  // whether the computer was silent for a while, and jobs did not reach it
  #writing: Promise<unknown> = Promise.resolve()
  #layers = new Map<string, Set<string>>()  // those that the computer was told about, for each project

  constructor(projects: Projects, lines: Lines) {
    this.#projects = projects; this.#lines = lines
    projects.opened = p => { p.on('bakes', () => this.#give(p)); void p.recheck().catch(console.error) }
  }

  #ask(m: object): boolean {
    const line = this.#lines.computer()
    try { line?.send(JSON.stringify(m)) } catch { return false }  // it is closing
    return line !== undefined
  }
  #tell(lines: Line[], m: object | Uint8Array<ArrayBuffer>) {
    const data = m instanceof Uint8Array ? m : JSON.stringify(m)
    for (const l of lines) try { l.send(data) } catch { /* it is closing */ }
  }
  #state() { return { type: 'plugins', online: this.#lines.computer() !== undefined, ...this.#known, ...(this.#scan ? { scan: this.#scan } : {}) } }

  // Tells a page that was just opened, or that asks.
  greet(page: Line) {
    if (this.#known && !this.#lines.computer()) { this.#missed = true; this.gone() }  // it fell silent without a goodbye
    this.#tell([page], this.#state())
    if (!this.#known) this.#ask({ do: 'list' })
  }

  // Sends what a project needs. The computer knows by the key whether it is new.
  #give(p: Project) {
    if (!this.#lines.computer()) return
    const before = this.#layers.get(p.id) ?? new Set(), now = new Set<string>(), seen = new Map<string, number>()
    for (const b of p.bakes ?? []) {
      const n = (seen.get(b.path) ?? 0) + 1, layer = `${p.id}:${b.path}${n > 1 ? `#${n}` : ''}`
      seen.set(b.path, n); now.add(layer)
      if (b.state === 'ready' || !b.job) continue
      this.#job(p, layer, b)
      this.#ask({ do: 'bake', layer, after: b.state === 'old' ? quiet : 0 })
    }
    for (const layer of before) if (!now.has(layer)) this.#ask({ do: 'close', layer })
    this.#layers.set(p.id, now)
  }
  #job(p: Project, layer: string, b: Bake, again = false) {
    this.#ask({ do: 'job', layer, project: p.id, key: b.key, job: b.job, places: places(p.data, b.path), ...(again ? { again } : {}) })
  }

  // What a page asks for.
  async asked(p: Project, w: Wish, page: Line): Promise<void> {
    if (w.do === 'plugins') return this.greet(page)
    if (w.do === 'hand') {
      const { at, ref: _, ...hand } = w
      return void this.#ask({ ...hand, layer: `${p.id}:${at.slice(0, Math.max(0, at.lastIndexOf('/')))}`, at })
    }
    if (!this.#lines.computer()) throw new Mistake(offline)
    if (w.do === 'scan') { if (this.#known) this.#known.searching = true; this.#ask({ do: 'scan' }); return this.#tell(this.#lines.pages(), this.#state()) }
    if (w.do === 'describe') return void this.#ask({ do: 'describe', plugin: w.plugin.toUpperCase() })
    const path = w.do === 'render' ? w.path : w.at.slice(0, Math.max(0, w.at.lastIndexOf('/'))), layer = `${p.id}:${path}`
    await p.settled()  // the edit that adds a plugin and the wish to open its window arrive together
    const b = await this.#projects.sound.job(p.id, p.data, path)
    this.#job(p, layer, b)  // it may be new to the computer if the bake is ready
    if (w.do === 'render') return void this.#ask({ do: 'render', layer, ref: w.ref ?? null, from: w.from, to: w.to })
    const index = places(p.data, path).indexOf(w.at)
    if (index < 0) throw new Mistake(`there is no plugin at "${w.at}", or it is bypassed`)
    this.#ask({ do: 'window', layer, index, open: w.open })
  }

  // The computer went away. Another one may still be there.
  gone() {
    this.#known = this.#scan = undefined; this.#layers.clear()
    this.#tell(this.#lines.pages(), this.#state())
    this.#ask({ do: 'list' })
  }

  // What the computer says.
  async heard(data: string | ArrayBuffer): Promise<void> {
    if (typeof data !== 'string') return this.#piece(data)
    const m = news.parse(JSON.parse(data))
    switch (m.type) {
      case 'hello': case 'plugins': case 'ready':
        this.#known = { computer: m.computer, shows: m.shows, version: m.version, searching: m.type !== 'ready', plugins: m.plugins }
        if (m.type !== 'plugins') this.#scan = undefined
        this.#tell(this.#lines.pages(), this.#state())
        if (m.type === 'hello' || (m.type === 'ready' && this.#missed)) { this.#missed = false; await this.#all() }
        return
      case 'scanning':
        this.#scan = { done: m.done, of: m.of, name: m.name }
        if (this.#known) this.#known.searching = true
        return this.#tell(this.#lines.pages(), m)
      case 'described': return this.#tell(this.#lines.pages(), m)
      case 'problem': {
        if (m.layer === undefined) return this.#tell(this.#lines.pages(), { type: 'trouble', message: m.message })
        const { project, path } = inLayer(m.layer)
        return this.#tell(this.#lines.pages(project), { type: 'trouble', path, message: m.message, crashed: m.crashed ?? false })
      }
      case 'baking': return this.#tell(this.#lines.pages(m.project), { type: 'baking', path: inLayer(m.layer).path, key: m.key, done: m.done })
      case 'window': return this.#tell(this.#lines.pages(inLayer(m.layer).project), { type: 'window', at: m.at, open: m.open })
      case 'baked': return this.#baked(await this.#projects.get(m.project), inLayer(m.layer).path, m.key)
      case 'changed': {
        const { path } = inLayer(m.layer)
        this.#tell(this.#lines.pages(m.project), { type: 'changed', path, at: m.at, moved: m.moved, holding: m.holding })
        if (!m.holding && m.state) await this.#changed(await this.#projects.get(m.project), m.layer, m.at, m.moved, m.state)
      }
    }
  }

  // Gives a computer that just connected everything that waits for a bake.
  async #all() {
    this.#layers.clear()
    for (const { id, data } of await this.#projects.store.list()) {
      if (!usesPlugins(data)) continue
      try {
        const p = await this.#projects.get(id)
        await p.recheck()
        this.#give(p)
      } catch (e) { console.error(e) }  // the other projects can go on
    }
  }

  // Notes the last bake of the layer, which plays until the next one is there.
  #baked(p: Project, path: string, key: string): Promise<void> {
    const store = this.#projects.store, name = 'baked/index.json'
    const written = this.#writing.then(async () => {
      if (!(await store.arrived(p.id, `baked/${key}.wav`))?.whole) return
      const found = await store.read(p.id, name, size => ({ from: 0, to: size - 1 }))
      const index = typeof found === 'string' ? {} : JSON.parse(await new Response(found.body).text()) as Obj
      if (index[path] !== key) {
        const bytes = new TextEncoder().encode(JSON.stringify({ ...index, [path]: key }))
        await store.write(p.id, name, new Blob([bytes]).stream(), { from: 0, length: bytes.length })
      }
      await p.recheck()
    })
    this.#writing = written.catch(() => {})
    return written
  }

  // Somebody let go of a knob in the window of a plugin: one edit, which can be undone like any other.
  async #changed(p: Project, layer: string, at: string, moved: Record<string, number>, state: string) {
    const path = at.slice(0, at.lastIndexOf('/')), now = () => p.bakes?.map(b => b.path + b.key).join()
    const before = now()
    try {
      const plugin = read(p.data, at) as Obj, set = isObj(plugin.parameters) ? plugin.parameters : {}
      const ops: Op[] = [{ op: 'set', at: `${at}/state`, value: state }]
      // A parameter that the project moves by itself stays as it is. The others are in the state.
      for (const [id, value] of Object.entries(moved)) if (typeof set[id] === 'number') ops.push({ op: 'set', at: `${at}/parameters/${id}`, value })
      await p.edit('You', `Change ${typeof plugin.name === 'string' && plugin.name ? plugin.name : plugin.id}`, ops)
    } catch (e) {
      if (!(e instanceof Mistake)) throw e
      this.#tell(this.#lines.pages(p.id), { type: 'trouble', path, message: `the change in the window was not taken: ${e.message}` })
    }
    // Without a new job, the plugin would keep a sound that the project doesn't have.
    if (now() !== before) return
    const b = await this.#projects.sound.job(p.id, p.data, path).catch(() => undefined)
    if (!b) return void this.#ask({ do: 'close', layer })
    this.#job(p, layer, b, true)
    if (b.state !== 'ready') this.#ask({ do: 'bake', layer, after: quiet })
  }

  // A part of a preview or the picture of a window goes on to the pages, with the address of the layer inside the project.
  #piece(data: ArrayBuffer) {
    const { head: said, sound } = unpacked(new Uint8Array(data)), { layer, ...head } = z.discriminatedUnion('type', [pieceHead, pictureHead]).parse(said)
    const { project, path } = inLayer(layer), text = new TextEncoder().encode(JSON.stringify(head.type === 'piece' ? { ...head, path } : head)), start = head.type === 'picture' ? 4 : 0
    const out = new Uint8Array(start + 4 + text.length + sound.length), numbers = new DataView(out.buffer)
    if (start) numbers.setUint32(0, pictureMark, true)
    numbers.setUint32(start, text.length, true); out.set(text, start + 4); out.set(sound, start + 4 + text.length)
    this.#tell(this.#lines.pages(project), out)
  }
}
