// The open project and everything that is done to it. Changes show at once, and the server confirms them.
import { apply, untouched } from '../../../server/src/address.ts'
import { keep, kept } from './keep.ts'
import { share } from './same.ts'
import type { Listen, Player, Range, Waveform } from './player.ts'
import { startOf } from '../sound/clock.ts'
import { type Bake, connect, type Hand, type LineNews, type Link, type Picture, readCatalogue, type Scan } from './server.ts'
import type { Catalogue, Edit, Obj, Op, Parameter, Plugin, Project, Update } from './types.ts'

// What the person has in hand. `layer` is the address of a layer or "master", `setting` of one setting,
// and `items` are clips and placements, such as "boom/clips/first" or "drums/source/placements/verse".
export type Selection = { layer: string; setting: string | null; items: string[] }

export type Tab = 'sound' | 'notes' | 'mixer' | 'movement'
export type Screen = 'edit' | 'mix'
export type State = {
  id: string | null
  project: Project | null
  edits: Edit[]
  catalogue: Catalogue | null
  selection: Selection
  playing: boolean
  loop: Range & { on: boolean }
  listen: Listen
  headphones: boolean  // hear every sound from its place around the head, instead of the stereo mix
  screen: Screen    // the timeline, or the places of the sounds
  tab: Tab          // the panel below the timeline
  lanes: string[]   // the settings whose automation is open on the timeline
  bakes: Bake[]     // the layers that play plugins, and whether their recordings are up to date
  connection: 'none' | 'opening' | 'open' | 'lost'
  message: string | null
  baking: { [key: string]: number }         // how far a recording is, from 0 to 1
  computer: boolean | null                  // whether the studio PC is there, once it is known
  computerName: string
  version: string | null                    // of the program there, once it is known. An old one says nothing
  update: Update | null                     // how far the program there is with updating itself, if it can
  shows: boolean                            // whether it can show the windows of plugins here
  live: boolean                             // and whether it can be played from here at once
  plugins: Plugin[]                         // what it has
  searching: boolean                        // and whether it still looks for more
  scan: Scan | null                         // how far that is
  windows: string[]                         // the plugins whose window is open there
  opening: string[]                         // and those that still load
  moved: { [at: string]: Record<string, number> }  // what was turned in such a window, by the address of the plugin
}

// A drag of a knob, a clip or a note: any number of updates, then one edit. Each update replaces the one before.
// `base` is the project without this gesture, but with what others changed since it began.
export type Gesture = { update(ops: Op[]): void; commit(label: string): void; cancel(): void; base(): Project }

type Pending = { ref: number; label: string; ops: Op[]; undoes?: number }

const start: State = {
  id: null, project: null, edits: [], catalogue: null, selection: { layer: 'master', setting: null, items: [] }, playing: false,
  loop: { from: 0, to: 0, on: false }, listen: {}, headphones: kept('headphones', false), screen: 'edit', tab: 'sound', lanes: [], bakes: [], connection: 'none', message: null, baking: {}, computer: null, computerName: '', version: null, update: null, shows: false, live: false, plugins: [], searching: false, scan: null, windows: [], opening: [], moved: {},
}

export class Studio {
  state: State = start
  #listeners = new Set<() => void>()
  #link: Link | undefined
  #player: Player | undefined
  #confirmed: Project | null = null  // the project as the server has it
  #pending: Pending[] = []           // edits on their way
  #hand: Op[] = []                   // what the present gesture changes
  #ref = 0
  #parameters: Record<string, Parameter[]> = {}  // of plugins, which are the same in every project
  #due = 0
  #tried = 0
  #retry = 0
  #previews = new Map<string, { ref: number; asked: number }>()  // of layers whose recording is not there yet
  #described = new Set<string>()
  #wishes = new Map<number, string>()  // for the windows of plugins
  #calls = new Map<number, string>()   // for direct lines to the studio PC
  #quiet: ReturnType<typeof setTimeout> | undefined

  subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  #set(change: Partial<State>) {
    this.state = { ...this.state, ...change }
    for (const l of this.#listeners) l()
  }

  // ----- opening -----

  open(id: string | null) {
    this.#link?.close()
    this.#link = this.#player = undefined
    this.#confirmed = null; this.#pending = []; this.#hand = []; this.#previews.clear(); this.#described.clear()
    this.#set({ ...start, catalogue: this.state.catalogue, headphones: this.state.headphones, screen: this.state.screen, tab: this.state.tab, id, connection: id ? 'opening' : 'none' })
    if (id) this.#join(id)
  }

  #join(id: string) {
    const mine = () => this.state.id === id
    if (!this.state.catalogue) readCatalogue().then(catalogue => this.#set({ catalogue: { ...catalogue, parameters: this.#parameters } }), e => this.tell(e.message))
    this.#link = connect(id, {
      player: player => { this.#player = player; player.headphones?.(this.state.headphones) },
      project: (project, edits) => {
        if (!mine()) return
        const first = !this.#confirmed
        this.#retry = 0
        this.#confirmed = project
        // After a lost connection: the edits that did not arrive are sent again.
        this.#pending = this.#pending.filter(p => p.undoes === undefined && !p.ops.every(op => untouched(project as unknown as Obj, op)))
        for (const p of this.#pending) this.#link!.edit(p.ref, p.label, p.ops)
        const { loop } = this.state
        this.#set({ edits, connection: 'open', ...(first ? { selection: { layer: project.tracks[0]?.id ?? 'master', setting: null, items: [] } } : {}) })
        this.#player!.load(project)
        if (loop.on) this.#player!.loop(loop)
        this.#show()
      },
      edit: edit => {
        if (!mine() || !this.#confirmed) return
        const confirmed = structuredClone(this.#confirmed)
        for (const op of edit.ops ?? []) apply(confirmed as unknown as Obj, op)
        this.#confirmed = confirmed
        this.#player!.load(confirmed)
        const { ops: _, ...known } = edit
        this.#set({ edits: [...this.state.edits, known] })
        this.#show()
      },
      bakes: bakes => {
        const ready = (list: Bake[]) => list.filter(b => b.state === 'ready').map(b => b.key).join()
        if (ready(bakes) !== ready(this.state.bakes)) this.#player?.baked?.()
        const before = new Set(this.state.bakes.map(b => b.key))
        const waits = new Set(bakes.filter(b => b.state !== 'ready').map(b => b.key))
        this.#set({ bakes, baking: Object.fromEntries(Object.entries(this.state.baking).filter(([key]) => waits.has(key))) })
        for (const b of bakes) if (b.state === 'ready') this.#dropPreview(b.path); else if (!before.has(b.key)) this.#preview(b.path)
      },
      done: ref => { this.#pending = this.#pending.filter(p => p.ref !== ref); this.#show() },
      line: news => this.lines?.(news),
      mistake: (message: string, ref?: number) => { const line = this.#calls.get(ref ?? 0); if (line) this.lines?.({ line, over: true }); const at = this.#wishes.get(ref ?? 0); if (at) this.#set({ opening: this.state.opening.filter(w => w !== at) }); this.#pending = this.#pending.filter(p => p.ref !== ref); this.#show(); this.tell(message.charAt(0).toUpperCase() + message.slice(1)) },
      playing: playing => this.#set({ playing }),
      baking: (key, done) => this.#set({ baking: { ...this.state.baking, [key]: done } }),
      computer: (computer, searching, scan, computerName = this.state.computerName, plugins = this.state.plugins, shows = this.state.shows, version, update, live = this.state.live) => {
        if (!computer) this.#described.clear()
        this.#set({ computer, searching, scan, shows, live, version: version ?? this.state.version, update: update ?? (version === undefined ? this.state.update : null), computerName, plugins, ...(computer ? {} : { computerName: '', plugins: [], version: null, update: null, shows: false, live: false, windows: [], opening: [], baking: {} }) })
      },
      scanning: scan => this.#set({ scan, searching: true }),
      described: (plugin, from, parameters) => {
        this.#parameters = { ...this.#parameters, [plugin.toUpperCase()]: [...(this.#parameters[plugin.toUpperCase()] ?? []).slice(0, from), ...parameters] }
        if (this.state.catalogue) this.#set({ catalogue: { ...this.state.catalogue, parameters: this.#parameters } })
      },
      window: (at, open) => this.#set({ opening: this.state.opening.filter(w => w !== at), windows: [...this.state.windows.filter(w => w !== at), ...(open ? [at] : [])] }),
      changed: (path, at, moved) => { this.#set({ moved: { ...this.state.moved, [at]: { ...this.state.moved[at], ...moved } } }); this.#preview(path) },
      piece: (head, sound) => { if (this.#previews.get(head.path)?.ref === head.ref) this.#player?.piece?.(head.path, head.from, head.frames, sound) },
      picture: (head, files) => this.pictures?.(head, files),
      trouble: (message, path) => { this.#set({ opening: this.state.opening.filter(w => !path || !w.startsWith(`${path}/`)) }); this.tell(message.charAt(0).toUpperCase() + message.slice(1)) },
      lost: () => {
        if (!mine()) return
        this.#set({ connection: 'lost' })
        setTimeout(() => { if (mine() && this.state.connection === 'lost') this.#join(id) }, Math.min(10_000, 500 * 2 ** this.#retry++))
      },
    })
  }

  // The project as the person sees it: what is kept, what is on its way, and what is in hand.
  #show() {
    if (this.#due) return
    this.#due = requestAnimationFrame(() => { this.#due = 0; this.#showNow() })
  }
  #showNow() {
    if (!this.#confirmed) return
    const project = share(this.state.project, this.#with(this.#hand))
    if (project !== this.state.project) this.#set({ project })
  }
  // The project as it would be after some operations.
  preview(project: Project, ops: Op[]): Project {
    const draft = structuredClone(project)
    for (const op of ops) apply(draft as unknown as Obj, op)
    return draft
  }
  #with(hand: Op[]): Project {
    const draft = structuredClone(this.#confirmed!)
    // An edit that just came back from the server can still be on the list, so what can't be done twice is skipped.
    for (const op of [...this.#pending.flatMap(p => p.ops), ...hand]) try { apply(draft as unknown as Obj, op) } catch { /* already done */ }
    return draft
  }

  // ----- changing -----

  edit(label: string, ops: Op[]) {
    if (!ops.length || !this.#link) return
    const ref = ++this.#ref
    this.#pending.push({ ref, label, ops })
    this.#link.edit(ref, label.slice(0, 200), ops)
    this.#showNow()
  }

  gesture(): Gesture {
    let last: Op[] = [], over = false
    const listen = (ops: Op[]) => {  // the ear needs fewer steps than the eye
      clearTimeout(this.#quiet)
      const wait = this.#tried + 40 - performance.now()
      const go = () => { this.#tried = performance.now(); this.#player?.try(ops) }
      if (wait <= 0) go(); else this.#quiet = setTimeout(go, wait)
    }
    return {
      base: () => this.#with([]),
      update: ops => { if (over) return; last = ops; this.#hand = ops; this.#show(); listen(ops) },
      commit: label => {
        if (over) return
        over = true; clearTimeout(this.#quiet); this.#hand = []
        if (last.length) this.edit(label, last)
      },
      cancel: () => {
        if (over) return
        over = true; clearTimeout(this.#quiet); this.#hand = []
        if (last.length) this.#player?.try([])
        this.#show()
      },
    }
  }

  // The last thing that you did yourself, whatever Claude did since.
  undo() {
    const undone = undoneOf(this.state.edits), last = this.state.edits.findLast(e => e.by === 'You' && !e.undoes && !undone.has(e.n))
    if (last) this.undoEdit(last.n); else this.tell('There is nothing of yours left to undo')
  }
  redo() {
    const { edits } = this.state, undone = undoneOf(edits)
    const newest = edits.findLast(e => e.by === 'You' && !e.undoes)?.n ?? 0
    const last = edits.find(e => e.by === 'You' && e.undoes && !undone.has(e.n) && e.n > newest && !edits.some(x => x.n === e.undoes![0] && x.undoes))
    if (last) this.undoEdit(last.n); else this.tell('There is nothing to redo')
  }
  undoEdit(n: number) {
    const ref = ++this.#ref
    this.#pending.push({ ref, label: '', ops: [], undoes: n })
    this.#link?.undo(ref, n)
  }
  restore(n: number) { this.#link?.restore(++this.#ref, n) }

  // ----- playing -----

  play() { this.#player?.play(); this.#previewAll() }
  pause() { this.#player?.pause() }
  toggle() { if (this.state.playing) this.pause(); else this.play() }
  seek(seconds: number) { this.#player?.seek(Math.min(Math.max(0, seconds), this.state.project?.length_seconds ?? 0)); for (const l of this.#listeners) l(); this.#previewAll() }
  now() { return this.#player?.now() ?? 0 }
  peak(at: string) { return this.#player?.peak(at) ?? -Infinity }
  reduction(at: string) { return this.#player?.reduction(at) ?? 0 }
  waveform(at: string): Promise<Waveform> { return this.#player?.waveform(at) ?? Promise.reject(new Error('no project is open')) }
  get writer() { const p = this.#player; return p?.write?.bind(p) }
  strike(at: string, pitch: number, velocity = 0.8, seconds = 2) { return this.#player?.strike(at, pitch, velocity, seconds) ?? (() => {}) }
  // While a hand still pulls on the loop, only its picture changes.
  setLoop(loop: Partial<Range & { on: boolean }>, heard = true) {
    const now = { ...this.state.loop, ...loop }
    if (now.on && now.to <= now.from) Object.assign(now, { from: 0, to: this.state.project?.length_seconds ?? 0 })
    this.#set({ loop: now })
    if (heard) this.#player?.loop(now.on && now.to > now.from ? { from: now.from, to: now.to } : null)
  }
  // Hear or silence some layers or clips, for yourself only. The project does not change.
  hear(listen: Listen) { this.#set({ listen }); this.#player?.listen(listen) }

  wear(headphones: boolean) { this.#set({ headphones }); keep('headphones', headphones); this.#player?.headphones?.(headphones) }

  // ----- the plugins of the studio PC -----

  // While a recording is not there yet, the studio PC plays the layer from the playhead on.
  #preview(path: string) {
    const { playing, computer, project } = this.state, last = this.#previews.get(path), time = performance.now()
    if (!playing || !computer || !project || !this.#link || (last && time - last.asked < 120)) return
    const now = this.now(), from = Math.max(0, Math.floor((now - startOf(project, path, now)) * 48000)), ref = ++this.#ref
    this.#previews.set(path, { ref, asked: time })
    this.#player?.dropPieces?.(path)
    this.#link.ask(ref, { do: 'render', path, from, to: from + 120 * 48000 })
  }
  #previewAll() { for (const b of this.state.bakes) if (b.state !== 'ready') this.#preview(b.path) }
  #dropPreview(path: string) { if (this.#previews.delete(path)) this.#player?.dropPieces?.(path) }

  // Asks for the names of the settings of a plugin, once.
  describe(plugin: string) {
    const name = plugin.toUpperCase()
    if (!this.state.computer || this.#parameters[name] || this.#described.has(name)) return
    this.#described.add(name)
    this.#link?.ask(++this.#ref, { do: 'describe', plugin: name })
  }
  updateProgram() { this.#link?.ask(++this.#ref, { do: 'update' }) }
  searchPlugins() { this.#link?.ask(++this.#ref, { do: 'scan' }) }
  openWindow(at: string, open: boolean) {
    if (open && !this.state.opening.includes(at)) this.#set({ opening: [...this.state.opening, at] })
    this.#wishes.set(++this.#ref, at)
    this.#link?.ask(this.#ref, { do: 'window', at, open })
  }

  // Takes the pictures of the window that this page shows.
  pictures: ((head: Picture, files: Uint8Array<ArrayBuffer>) => void) | undefined
  hand(at: string, hand: Hand) { this.#link?.hand(at, hand) }

  // A direct line to the studio PC, on which somebody plays the plugins of a layer (live/live.ts).
  lines: ((news: LineNews) => void) | undefined
  openLine(path: string, line: string, offer: string) { this.#calls.set(++this.#ref, line); this.#link?.ask(this.#ref, { do: 'live', path, line, offer }) }
  endLine(path: string, line: string) { if (this.state.computer) this.#link?.ask(++this.#ref, { do: 'live', path, line, over: true }) }

  // ----- looking -----

  select(change: Partial<Selection>) { this.#set({ selection: { ...this.state.selection, ...change } }) }
  show(tab: Tab) { this.#set({ tab }) }
  turnTo(screen: Screen) { this.#set({ screen }) }
  // Opens the automation of a setting on the timeline.
  automate(at: string) {
    this.#set({ lanes: this.state.lanes.includes(at) ? this.state.lanes : [...this.state.lanes, at] })
    this.select({ setting: at })
  }
  closeLane(at: string) { this.#set({ lanes: this.state.lanes.filter(l => l !== at) }) }
  tell(message: string | null) { this.#set({ message }) }
}

// An undone edit can be redone, which is the undo of an undo.
export function undoneOf(edits: Edit[]): Set<number> {
  const undone = new Set<number>()
  for (const e of edits.toReversed()) if (!undone.has(e.n)) for (const n of e.undoes ?? []) undone.add(n)
  return undone
}

export const studio = new Studio()
