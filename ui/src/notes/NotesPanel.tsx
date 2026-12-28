// The note editor, the drum editor and the library of patterns. The three show the pattern that is on the table.
import { families } from '../core/colour.ts'
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { openMenu, type MenuItem } from '../controls/menu.tsx'
import { keep as remember, kept } from '../core/keep.ts'
import type { Shortcuts } from '../core/keys.ts'
import { type Gesture, studio } from '../core/studio.ts'
import { nameOf, type Layer, type Obj, type Note, type Op, type Placement } from '../core/types.ts'
import { useStore } from '../core/store.ts'
import { useKeys } from '../core/useKeys.ts'
import { useStudio } from '../core/useStudio.ts'
import { useTempo } from '../core/useTempo.ts'
import { connectKeyboard, forgetKeyboard, hearKeys, keyboard, type Hears } from '../live/keyboard.ts'
import { endLive, goLive, live, playLive, plays, stayLive } from '../live/live.ts'
import { count, lag } from './click.ts'
import { fillRow, fills, moveHits, rowsOf, type Row } from './drums.ts'
import { gridName, quantize, snap, stepOf, steps, type Grid } from './grid.ts'
import { lengthName, Library } from './Library.tsx'
import { choose, load, save } from './midi.ts'
import { add, beatOf, beatsOf, clamp, copy, find, merge, move, pitchOf, remove, tidy, type Edited, type Picked } from './notes.ts'
import { create, discard, gather, insidePattern, isDrums, lengthOf, makeOwn, onTrack, patternAt, place, players, rename, resize, startOf, uses, writeNotes, writeTake } from './patterns.ts'
import { bendOf, padLetters, pianoLetters, Recorder, withControls } from './recorder.ts'
import { Surface, type Draft } from './Surface.tsx'
import './notes.css'

const none: Note[] = [], nobody: Picked = new Set(), plain = families.score
const addressOf = (track: string, p: Placement) => `${track}/source/placements/${p.id}`

let clipboard: Note[] = []

type Recording = { recorder: Recorder; gesture: Gesture; before: Note[]; pattern: string; stop: () => void }

export function NotesPanel() {
  const project = useStudio(s => s.project), selection = useStudio(s => s.selection), catalogue = useStudio(s => s.catalogue)
  const listen = useStudio(s => s.listen), computer = useStudio(s => s.computer), canLive = useStudio(s => s.live), playing = useStudio(s => s.playing), id = useStudio(s => s.id)
  const root = useRef<HTMLDivElement>(null), said = useRef<HTMLDivElement>(null)
  const [grid, setGrid] = useState<Grid>(() => kept('grid', { step: 0.25, triplet: false, snap: true })), [renaming, setRenaming] = useState<string>()
  const [loosePattern, setLoose] = useState<{ track: string; pattern: string }>()  // on the table without being in the film
  const [held, setHeld] = useState<{ of: Note[]; picked: Picked }>({ of: none, picked: nobody }), [draft, setDraft] = useState<Draft>()
  const [padKey, setPad] = useState<number>(), [sliding, setSliding] = useState<{ before: Note[]; picked: Picked; result: Note[]; strength: number; swing: number }>()
  const recording = useRef<Recording>(undefined), [taken, setTaken] = useState<Note[]>()
  const last = useRef(new Map<string, string>())  // the placement that was open on each track

  const tempo = useTempo()
  const all = useMemo(() => [...players(project?.tracks)], [project?.tracks])

  // ----- what is on the table -----
  const table = useMemo(() => {
    if (!project) return undefined
    for (const item of selection.items) {
      const m = /^(.+)\/source\/placements\/([^/]+)$/.exec(item), on = m && all.find(x => x.track === m[1]), placement = on && on.layer.source?.placements?.find(p => p.id === m[2])
      if (placement) return { ...on, placement, pattern: patternAt(project, placement.pattern) }
    }
    const near = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
    const on = all.find(x => x.track === loosePattern?.track) ?? all.find(x => near(selection.layer, x.track)) ?? all.find(x => x.layer.source?.placements?.length) ?? all[0]
    if (!on) return undefined
    if (loosePattern?.track === on.track) return { ...on, placement: undefined, pattern: patternAt(project, loosePattern.pattern) }
    const list = on.layer.source?.placements ?? [], placement = list.find(p => p.id === last.current.get(on.track)) ?? list[0]
    return { ...on, placement, pattern: placement && patternAt(project, placement.pattern) }
  }, [project, all, selection, loosePattern])
  const { track = '', layer, placement, pattern } = table ?? {}
  useEffect(() => { if (placement) last.current.set(track, placement.id) }, [track, placement?.id])
  useEffect(() => { setLoose(undefined) }, [selection])

  const drums = !!layer && isDrums(layer), notes = pattern?.notes ?? none, length = pattern?.beats ?? 4
  const picked = useMemo(() => find(held.of, held.picked, notes), [held, notes])
  const starts = useMemo(() => (project && track ? tempo.beats(startOf(project, track)) : 0), [project, track, tempo])
  const bar = tempo.bar(starts + (placement?.beat ?? 0)).beats
  const shown = taken ? [...notes, ...taken] : draft?.notes ?? notes, shownPicked = draft?.picked ?? picked
  const rows = useMemo(() => (drums && layer ? rowsOf(layer.children ?? [], shown) : undefined), [drums, layer, shown])
  const pad = rows?.some(r => r.key === padKey) ? padKey : rows?.[0]?.key
  const colour = layer?.colour ?? pattern?.colour ?? plain
  useEffect(() => { setHeld({ of: none, picked: nobody }); setDraft(undefined); setSliding(undefined) }, [pattern?.id, track])
  useEffect(() => { remember('grid', grid) }, [grid])

  // Whatever placement of this pattern plays on this track moves the playhead.
  const inside = (seconds: number): number | undefined => {
    if (!pattern) return undefined
    const beat = tempo.beats(seconds) - starts
    for (const p of layer?.source?.placements ?? []) if (p.pattern === pattern.id) { const at = insidePattern(beat, p, pattern); if (at !== undefined) return at }
    return undefined
  }

  // ----- changing notes -----
  const pick = (next: Picked, of = notes) => setHeld({ of, picked: next })
  function keep({ notes: mine, picked: chosen, label }: Draft, before = notes) {
    setDraft(undefined)
    if (!pattern) return
    const theirs = patternAt(studio.state.project!, pattern.id)?.notes ?? (before.length ? [] : before), out = merge(before, mine, theirs)
    pick(out === mine ? chosen : find(mine, chosen, out), out)
    if (mine !== before) run(writeNotes(pattern, out, label ?? 'Changed notes'))
  }
  const run = (change: { label: string; ops: Op[] }) => studio.edit(change.label, change.ops)
  const say = (words: string | undefined) => { const el = said.current!; el.textContent = words ?? ''; el.hidden = !words }
  const things = (n: number) => (n === 1 ? (drums ? 'a hit' : 'a note') : `${n} ${drums ? 'hits' : 'notes'}`)
  const change = (how: (notes: Note[], picked: Picked) => Edited, label: string) => { if (picked.size) keep({ ...how(notes, picked), label: `${label} ${things(picked.size)}` }) }
  const nudge = (beats: number, up: number) => change((n, p) => {
    const out = drums ? moveHits(n, p, { beats, rows: -up }, rows!, length) : move(n, p, { beats, pitch: up }, length)
    if (up) { const heard = out.notes[[...p][0]!]!; strike(pitchOf(heard.pitch), 0.8)() }
    return out
  }, 'Moved')

  // ----- hearing keys and pads -----
  const sounding = useRef(new Map<number, () => void>())
  const flash = (pitch: number) => {
    const el = root.current?.querySelector(`[data-key="${pitch}"]`)
    if (el) { el.classList.add('nt-struck'); setTimeout(() => el.classList.remove('nt-struck'), 130) }
  }
  /** Returns how to let go. A drum rings to its end. */
  function strike(pitch: number, velocity: number): () => void {
    flash(pitch)
    if (drums) {
      setPad(pitch)
      const hit = rows?.find(r => r.key === pitch)
      if (hit?.pad) studio.strike(`${track}/${hit.pad}`, pitch, velocity)
      return () => {}
    }
    if (plays(`${track}/source`)) {  // on the studio PC, which plays the key as long as it is held
      playLive(0x90, pitch, Math.max(1, Math.round(velocity * 127)))
      return () => playLive(0x80, pitch, 0)
    }
    const stop = track ? studio.strike(track, pitch, velocity, 4) : () => {}
    return () => { setTimeout(stop, 120) }
  }
  const now = (ago = 0) => Math.max(0, studio.now() - ago / 1000 - (recording.current ? lag() : 0))
  const press = (name: string, pitch: number, velocity: number, ago = 0) => {
    sounding.current.get(pitch)?.()
    sounding.current.set(pitch, strike(pitch, velocity))
    const r = recording.current, at = r && studio.state.playing ? inside(now(ago)) : undefined
    if (r && at !== undefined) { r.recorder.press(name, pitch, velocity, at, (performance.now() - ago) / 60000 * tempo.bpm(now()), drums); setTaken([...r.recorder.taken]) }
  }
  const release = (name: string, pitch: number) => {
    sounding.current.get(pitch)?.(); sounding.current.delete(pitch)
    const r = recording.current
    if (r) { r.recorder.release(name, performance.now() / 60000 * tempo.bpm(now())); setTaken([...r.recorder.taken]) }
  }

  // A MIDI keyboard. Its pedal holds the keys here, unless the studio PC does that.
  const pedal = useRef<{ down: boolean; later: Set<number> }>({ down: false, later: new Set() })
  const hear: Hears = (status, a, b, ago) => {
    const kind = status >> 4, name = `midi ${a}`, there = plays(`${track}/source`), foot = pedal.current
    if (kind === 9 && b) { foot.later.delete(a); return press(name, a, tidy(b / 127), ago) }
    if (kind === 8 || kind === 9) {
      const r = recording.current
      r?.recorder.release(name, (performance.now() - ago) / 60000 * tempo.bpm(now()))
      if (foot.down && !there) return void foot.later.add(a)
      return release(name, a)
    }
    if (kind === 11 && a >= 120) return playLive(status, a, b)
    const id = kind === 11 ? `cc${a}` : kind === 13 ? 'pressure' : kind === 14 ? 'bend' : undefined
    if (there) playLive(0x80 | (status & 0x70), a, b)
    if (id === 'cc64') {
      foot.down = b >= 64
      if (!foot.down) { for (const key of foot.later) release(`midi ${key}`, key); foot.later.clear() }
    }
    const at = id && recording.current && studio.state.playing && !drums ? inside(now(ago)) : undefined
    if (at !== undefined) recording.current!.recorder.control(id!, kind === 11 ? b / 127 : kind === 13 ? a / 127 : bendOf(a, b), at)
  }
  const hears = useRef(hear); hears.current = hear
  useEffect(() => hearKeys((...key) => hears.current(...key)), [])
  // The line belongs to one track.
  const lines = useStore(live, l => l.path), lineIs = useStore(live, l => l.is), delay = useStore(live, l => l.delay), midi = useStore(keyboard, k => k), sourceHere = `${track}/source`
  useEffect(() => { if (track && live.state.path && live.state.path !== sourceHere) endLive() }, [sourceHere])
  useEffect(() => { stayLive(!!taken) }, [!!taken, lineIs])

  // ----- recording: the pattern loops, and each pass adds to the last -----
  const stopRecording = () => {
    const r = recording.current
    if (!r) return
    recording.current = undefined
    r.stop(); setTaken(undefined)
    const played = r.recorder.finish(performance.now() / 60000 * tempo.bpm(studio.now()))
    if (!played.length && !r.recorder.moved.size) return r.gesture.cancel()
    const base = patternAt(r.gesture.base(), r.pattern)
    if (!base) return r.gesture.cancel()
    const out = [...(base.notes ?? []), ...played], what = `${played.length} ${drums ? (played.length === 1 ? 'hit' : 'hits') : played.length === 1 ? 'note' : 'notes'}`
    const { label, ops } = writeTake(base, out, r.recorder.moved.size ? withControls(base.controls, r.recorder.moved, base.beats) : undefined, `Recorded ${what}`)
    r.gesture.update(ops); r.gesture.commit(label)
    studio.tell(`Kept ${what} as you played ${played.length === 1 ? 'it' : 'them'}. Quantize when you like.`)
  }
  function startRecording() {
    if (!pattern || !placement || recording.current) return
    const beat = starts + (placement.beat ?? 0), long = Math.min(pattern.beats, lengthOf(placement, pattern)), from = tempo.seconds(beat), to = Math.min(tempo.seconds(beat + long), project!.length_seconds)
    if (to - from < 0.2) return studio.tell('This pattern starts after the end of the film, so it can\'t loop.')
    const loop = studio.state.loop, gesture = studio.gesture(), recorder = new Recorder(pattern.beats), before = notes, open = pattern
    // Fetches the pads, so that the first hit already sounds at once.
    for (const r of rows ?? []) if (r.pad) studio.strike(`${track}/${r.pad}`, r.key, 0.8)()
    const quiet = count(() => {
      if (!studio.state.playing) return undefined
      const at = studio.now(), b = tempo.beats(at), k = Math.ceil(b - 1e-6), next = tempo.seconds(k), wraps = next >= to - 0.01, first = tempo.bar(wraps ? beat : k)
      return wraps ? { wait: to - at, strong: true } : { wait: next - at, strong: Math.abs(first.beat - k) < 1e-6 }
    })
    // A hit goes to the engine once it has faded from the ear, so that it is not heard twice in the pass that made it.
    let sent = 0
    const ages = new Map<Note, number>(), after = Math.min(2, (to - from) / 2) * 1000
    const timer = setInterval(() => {
      const t = performance.now()
      for (const n of recorder.taken) if (!ages.has(n)) ages.set(n, t)
      const old = recorder.taken.filter(n => t - ages.get(n)! > after)
      if (old.length > sent) { sent = old.length; gesture.update(writeNotes(open, [...before, ...old.map(n => ({ ...n }))], 'Recording').ops) }
    }, 100)
    recording.current = {
      recorder, gesture, before, pattern: pattern.id,
      stop() { quiet(); clearInterval(timer); studio.pause(); studio.setLoop(loop); studio.seek(from) },
    }
    setTaken([]); setDraft(undefined); pick(nobody)
    studio.pause(); studio.setLoop({ from, to, on: true }); studio.seek(from); studio.play()
  }
  // Pausing with the space bar ends a recording too.
  const played = useRef(false)
  useEffect(() => { if (recording.current && played.current && !playing) stopRecording(); played.current = playing }, [playing])
  const leave = useRef(stopRecording); leave.current = stopRecording
  useEffect(() => () => leave.current(), [pattern?.id, track])

  // ----- keys -----
  const average = notes.length ? notes.reduce((sum, n) => sum + pitchOf(n.pitch), 0) / notes.length : 62
  const firstLetter = useMemo(() => clamp(Math.floor((average - 3) / 12), 1, 8) * 12, [pattern?.id, notes.length > 0])
  const letters: Shortcuts = {}
  if (layer) [...(drums ? padLetters : pianoLetters)].forEach((letter, i) => {
    const pitch = drums ? rows?.[i]?.key : firstLetter + i
    if (pitch === undefined) return
    for (const [name, velocity] of [[letter, 0.8], [`shift+${letter}`, 1]] as const)
      letters[name] = { does: drums ? `Play ${rows![i]!.name}` : `Play a key`, run: () => press(letter, pitch, velocity), up: () => release(letter, pitch) }
  })
  const step = stepOf(grid)
  const copyOut = () => { clipboard = [...picked].map(i => notes[i]!).map(({ id: _, ...n }) => n) }
  useKeys(root, pattern ? {
    ...letters,
    Delete: { does: 'Remove the picked notes', run: () => change(remove, 'Removed') },
    Escape: { does: 'Let go of the picked notes', run: () => { if (!picked.size) return false; pick(nobody) } },
    'mod+a': { does: 'Pick every note', run: () => pick(new Set(notes.keys())) },
    'mod+c': { does: 'Copy notes', run: copyOut },
    'mod+x': { does: 'Cut notes', run: () => { copyOut(); change(remove, 'Cut') } },
    'mod+v': { does: 'Paste notes at the playhead', run: () => {
      if (!clipboard.length) return
      const first = Math.min(...clipboard.map(beatOf)), at = inside(studio.now()), by = at === undefined ? 0 : snap(at, grid) - first
      const more = clipboard.map(n => ({ ...n, beat: tidy(beatOf(n) + by) })).filter(n => beatOf(n) < length)
      if (more.length) keep({ ...add(notes, more), label: `Pasted ${things(more.length)}` })
    } },
    'mod+d': { does: 'Repeat the picked notes right after', run: () => {
      if (!picked.size) return
      const chosen = [...picked].map(i => notes[i]!), from = Math.min(...chosen.map(beatOf)), to = Math.max(...chosen.map(n => beatOf(n) + beatsOf(n))), by = Math.max(step, Math.ceil((to - from) / step - 1e-6) * step)
      const out = copy(notes, picked), more = out.notes.slice(notes.length).map(n => ({ ...n, beat: tidy(beatOf(n) + by) })).filter(n => beatOf(n) < length)
      if (more.length) keep({ ...add(notes, more), label: `Repeated ${things(more.length)}` }); else studio.tell('There is no room left in the pattern')
    } },
    ArrowUp: { does: 'Move up', run: () => nudge(0, 1) }, ArrowDown: { does: 'Move down', run: () => nudge(0, -1) },
    'shift+ArrowUp': { does: 'An octave up', run: () => nudge(0, drums ? 1 : 12) }, 'shift+ArrowDown': { does: 'An octave down', run: () => nudge(0, drums ? -1 : -12) },
    ArrowLeft: { does: 'A step earlier', run: () => nudge(-step, 0) }, ArrowRight: { does: 'A step later', run: () => nudge(step, 0) },
  } : {})
  useKeys(null, taken ? letters : {})  // while recording they play wherever the mouse is

  if (!project) return <div className="nt" ref={root}><div ref={said} /></div>

  // ----- patterns -----
  const show = (e: MouseEvent<HTMLElement>, name: string, items: MenuItem[]) => openMenu(e.type === 'contextmenu' ? { x: e.clientX, y: e.clientY } : e.currentTarget, items, name)
  const openPlacement = (on: string, p: Placement) => studio.select({ layer: on, setting: null, items: [addressOf(on, p)] })
  const openPattern = (which: string) => {
    if (which === pattern?.id) return
    const found = uses(project, which), here = found.filter(u => u.track === track), at = tempo.beats(studio.now())
    const best = (here.length ? here : found).toSorted((a, b) => Math.abs(starts + (a.placement.beat ?? 0) - at) - Math.abs(starts + (b.placement.beat ?? 0) - at))[0]
    if (best) return openPlacement(best.track, best.placement)
    if (track) { studio.select({ items: [] }); queueMicrotask(() => setLoose({ track, pattern: which })) }
  }
  // The bar of the playhead if it is free there, else the nearest free bar. The last one may go on after the film.
  const freeBeat = (on: Layer, beats: number): number | undefined => {
    const at = tempo.bar(Math.max(starts, tempo.beats(studio.now()))).beat - starts, end = tempo.beats(project.length_seconds) - starts
    const taken = (on.source?.placements ?? []).map(p => [p.beat ?? 0, (p.beat ?? 0) + (p.beats ?? patternAt(project, p.pattern)?.beats ?? 0)] as const)
    for (const last of [end - beats, end - 1]) for (let k = 0; k * bar <= end; ++k) for (const b of [at + k * bar, at - k * bar])
      if (b >= 0 && b <= last + 1e-6 && !taken.some(([from, to]) => from < b + beats - 1e-6 && to > b + 1e-6)) return tidy(b)
    return undefined
  }
  const full = (on: Layer) => studio.tell(`${nameOf(on)} has no free place left. Drag the pattern to where you want it.`)
  const newPattern = () => {
    if (!layer) return studio.tell('Add an instrument or drum track first.')
    const beat = freeBeat(layer, bar), made = create(project, 'New pattern', bar, beat === undefined ? undefined : { track, layer, beat })
    run(made)
    if (!made.placement) { studio.select({ layer: track, items: [] }); queueMicrotask(() => setLoose({ track, pattern: made.pattern })); return full(layer) }
    studio.select({ layer: track, setting: null, items: [`${track}/source/placements/${made.placement}`] })
  }
  const useHere = (which: string) => {
    const p = patternAt(project, which)
    if (!p || !layer) return
    const beat = freeBeat(layer, p.beats)
    if (beat === undefined) return full(layer)
    const made = place(p, track, layer, beat)
    run(made); studio.select({ layer: track, setting: null, items: [`${track}/source/placements/${made.placement}`] })
  }
  const makeThisOwn = () => {
    if (!placement) return
    const made = makeOwn(project, { track, layer: layer!, placement })
    run(made); studio.tell('This one is now a pattern of its own.')
  }
  const patternMenu = (which: string, e: MouseEvent<HTMLElement>) => {
    const p = patternAt(project, which), found = p ? uses(project, which) : []
    if (!p) return
    show(e, nameOf(p), [
      { title: found.length > 1 ? `Used ${found.length} times. Change one, all change.` : found.length ? 'Used once' : 'Not in the film yet' },
      ...(found.length > 1 && which === pattern?.id && placement ? [{ label: 'Make the open one its own', run: makeThisOwn }] : []),
      ...(layer ? [{ label: `Use it again on ${nameOf(layer)}`, run: () => useHere(which) }] : []),
      ...(found.length > 1 ? [{ label: 'Select all of them', run: () => studio.select({ items: found.map(u => addressOf(u.track, u.placement)) }) }] : []),
      { label: 'Rename', run: () => setRenaming(which) },
      { label: 'Save as a MIDI file', run: () => save(id!, { pattern: which }) },
      { label: found.length ? `Remove it, and its ${found.length === 1 ? 'clip' : `${found.length} clips`}` : 'Remove it', run: () => run(discard(project, p)) },
      ...(found.length > 1 ? [{ title: 'Where it is' }, ...found.map(u => ({ label: `${nameOf(u.layer)}, bar ${tempo.position(tempo.beats(startOf(project, u.track)) + (u.placement.beat ?? 0))}`, checked: u.placement === placement, run: () => { openPlacement(u.track, u.placement); studio.seek(tempo.seconds(tempo.beats(startOf(project, u.track)) + (u.placement.beat ?? 0))) } }))] : []),
    ])
  }
  const kinds = new Map<string, boolean>(), counts = new Map<string, number>()
  for (const { layer: l } of all) for (const p of l.source?.placements ?? []) { counts.set(p.pattern, (counts.get(p.pattern) ?? 0) + 1); kinds.set(p.pattern, isDrums(l)) }
  const here = new Set(layer?.source?.placements?.map(p => p.pattern))
  const entries = (project.patterns ?? []).map(p => ({ pattern: p, used: counts.get(p.id) ?? 0, drums: kinds.get(p.id) ?? false }))
    .toSorted((a, b) => Number(here.has(b.pattern.id)) - Number(here.has(a.pattern.id)))

  // ----- tools -----
  const slide = (strength: number | undefined, swing: number | undefined): typeof sliding => {
    const q = sliding && (sliding.result === notes || draft || find(sliding.result, new Set(sliding.result.keys()), notes).size === notes.length) ? sliding : { before: notes, picked, result: notes, strength: 0, swing: 0 }
    const next = { ...q, strength: strength ?? (q.strength || 1), swing: swing ?? q.swing }
    return { ...next, result: quantize(q.before, q.picked, grid, length, next) }
  }
  const preview = (q: ReturnType<typeof slide>) => { setSliding(q); setDraft({ notes: q!.result, picked: new Set(q!.picked) }) }
  const settle = (q = sliding) => {
    if (!q) return
    setSliding(q)
    if (JSON.stringify(q.result) === JSON.stringify(notes)) return setDraft(undefined)
    keep({ notes: q.result, picked: new Set(q.picked), label: `Quantized ${q.picked.size ? things(q.picked.size) : 'everything'} to ${gridName(grid)}${q.strength < 1 ? `, ${Math.round(q.strength * 100)} %` : ''}${q.swing ? `, swing ${Math.round(q.swing * 100)} %` : ''}` })
  }
  const slider = (name: string, value: number, go: (v: number) => ReturnType<typeof slide>, title: string) => (
    <input type="range" aria-label={name} title={title} min={0} max={100} value={Math.round(value * 100)} disabled={!notes.length || !!taken}
      onChange={e => preview(go(Number(e.target.value) / 100))} onPointerUp={() => { if (draft) settle() }} onKeyUp={() => { if (draft) settle() }} onBlur={() => { if (draft) settle() }} />
  )
  const setLength = (beats: number, repeat = false) => { if (pattern) run(resize(project, pattern, beats, repeat)) }
  const midiMenu = (e: MouseEvent<HTMLElement>) => {
    const into = (on?: string) => () => choose(file => load(id!, file, studio.now(), on).then(remarks => studio.tell(on ? `Added ${file.name} to ${nameOf(layer!)}` : remarks || `Added ${file.name}`), (x: Error) => studio.tell(x.message)))
    show(e, 'MIDI files', [
      { title: 'Import at the playhead' }, ...(layer ? [{ label: `A MIDI file, onto ${nameOf(layer)}`, run: into(track) }] : []), { label: 'A MIDI file, onto new tracks', run: into() },
      { title: 'Export as a MIDI file' }, ...(pattern ? [{ label: 'This pattern', run: () => save(id!, { pattern: pattern.id }) }] : []),
      ...(layer ? [{ label: `${nameOf(layer)}, the whole film`, run: () => save(id!, { track }) }] : []), { label: 'Every track', run: () => save(id!) },
    ])
  }
  const rowMenu = (row: Row, e: MouseEvent<HTMLElement>) => {
    setPad(row.key)
    const at = `${track}/${row.pad}`, muted = layer?.children?.find(c => c.id === row.pad)?.mute, alone = listen.solo?.includes(at)
    const kit = catalogue?.drum_kit.find(k => k.key !== undefined && pitchOf(k.key) === row.key)
    show(e, row.name, [
      { title: row.name }, ...fills.map(f => ({ label: f.name, run: () => keep({ notes: fillRow(notes, row.key, length, f.fill), picked: new Set<number>(), label: `${row.name}: ${f.name.toLowerCase()}` }) })),
      ...(row.pad ? [
        { title: 'Its sound' }, { label: muted ? 'Unmute' : 'Mute', run: () => studio.edit(`${muted ? 'Unmuted' : 'Muted'} ${row.name}`, [{ op: 'set', at: `${at}/mute`, value: !muted }]) },
        { label: alone ? 'Hear everything again' : 'Hear it alone', run: () => studio.hear({ ...listen, solo: alone ? [] : [at] }) },
        { label: 'Open its settings', run: () => { studio.select({ layer: at, setting: null, items: [] }); studio.show('sound') } },
      ] : kit ? [{ title: 'No pad plays this key' }, { label: `Add a ${nameOf(kit).toLowerCase()} pad`, run: () => studio.edit(`Added ${nameOf(kit)} to ${nameOf(layer!)}`, [{ op: 'add', to: `${track}/children`, item: kit as unknown as Obj }]) }] : []),
    ])
  }
  const noteMenu = (e: MouseEvent<HTMLElement>) => {
    e.preventDefault()
    if (!pattern) return
    const index = Number((e.target as HTMLElement).dataset.note ?? NaN), chosen = Number.isNaN(index) || picked.has(index) ? picked : new Set([index])
    pick(chosen)
    show(e, 'Notes', [
      { label: 'Quantize', run: () => keep({ notes: quantize(notes, chosen, grid, length, { strength: 1, swing: 0 }), picked: new Set(chosen), label: `Quantized to ${gridName(grid)}` }) },
      { label: 'Pick every note', run: () => pick(new Set(notes.keys())) },
      ...(chosen.size ? [{ label: chosen.size === 1 ? 'Remove it' : `Remove ${chosen.size}`, run: () => keep({ ...remove(notes, chosen), label: `Removed ${things(chosen.size)}` }) }] : []),
    ])
  }
  const used = pattern ? counts.get(pattern.id) ?? 0 : 0
  const placedPads = placement?.layers
  const silent = new Set((layer?.children ?? []).filter(c => c.mute || (placedPads && !placedPads.includes(c.id))).map(c => c.id))
  const loose = layer?.source?.notes?.length ?? 0

  return (
    <div className="nt" ref={root}>
      <div className="nt-tools" role="toolbar" aria-label="Notes">
        <button className="button" aria-haspopup="menu" title="Choose another track" disabled={!all.length}
          onClick={e => show(e, 'Tracks', all.map(x => ({ label: nameOf(x.layer), checked: x.track === track, run: () => studio.select({ layer: x.track, setting: null, items: [] }) })))}>{layer ? nameOf(layer) : 'No track'} ▾</button>
        <button className="button rec" aria-pressed={!!taken} disabled={!placement || !pattern} onClick={() => (taken ? stopRecording() : startRecording())}
          title={placement ? 'Play the pads or the keys while the pattern loops' : 'Put the pattern in the film first, then record'}>{taken ? 'Stop' : 'Record'}</button>
        {layer?.source?.type === 'plugin' && <button className="button live" aria-pressed={lines === sourceHere && lineIs !== 'off'} disabled={lines !== sourceHere && !computer}
          title={!computer ? 'The studio PC is not connected' : 'Play the plugin on the studio PC with the keys, and hear it here at once'}
          onClick={() => { if (lines === sourceHere) endLive(); else if (canLive) void goLive(sourceHere); else studio.tell('The program on the studio PC is too old for this. Update it in the menu "Studio PC" at the top.') }}>{lines !== sourceHere ? 'Play live' : lineIs === 'opening' ? 'Connecting…' : delay === null ? 'Live' : `Live, ${delay} ms`}</button>}
        <button className="button" aria-haspopup="menu" title="Play with a MIDI keyboard that is connected to this computer" onClick={e => midi.is === 'on'
          ? show(e, 'MIDI keyboard', [{ title: midi.names.length ? midi.names.join(', ') : 'None is connected' }, { label: 'Stop listening to it', run: forgetKeyboard }]) : void connectKeyboard()}>{midi.is === 'on' && midi.names.length ? `${midi.names[0]} ▾` : 'MIDI keyboard'}</button>
        <div className="group" role="group" aria-label="Grid">
          {steps.map(s => <button key={s.step} className="button" aria-pressed={grid.step === s.step} onClick={() => setGrid({ ...grid, step: s.step })}>{s.name}</button>)}
          <button className="button" aria-pressed={grid.triplet} title="Three steps where there were two" onClick={() => setGrid({ ...grid, triplet: !grid.triplet })}>Triplet</button>
        </div>
        <label title="New and moved notes land on the grid. Hold ⌘ or Ctrl to move freely."><input type="checkbox" checked={grid.snap} onChange={e => setGrid({ ...grid, snap: e.target.checked })} />Snap</label>
        <button className="button" disabled={!notes.length || !!taken} title="Put the notes, or the picked ones, on the grid" onClick={() => settle(slide(1, undefined))}>Quantize</button>
        {slider('How much to quantize', sliding?.strength ?? 0, v => slide(v, undefined), 'Slide the notes towards the grid')}
        <label>Swing{slider('Swing', sliding?.swing ?? 0, v => slide(undefined, v), 'Push every second step later')}</label>
        <span className="nt-space" />
        {pattern && used > 1 && <button className="button" aria-haspopup="menu" title="A change here changes every copy" onClick={e => patternMenu(pattern.id, e)}>Used {used} times ▾</button>}
        {pattern && <button className="button" aria-haspopup="menu" title="How long the pattern is" onClick={e => show(e, 'Pattern length', [
          { title: 'Pattern length' }, ...[1, 2, ...[1, 2, 4, 8, 16].map(k => k * bar)].filter((b, i, l) => l.indexOf(b) === i).map(b => ({ label: lengthName(b, bar), checked: b === pattern.beats, run: () => setLength(b) })),
          { label: 'Twice as long, repeated', run: () => setLength(pattern.beats * 2, true) }])}>{lengthName(pattern.beats, bar)} ▾</button>}
        <button className="button" aria-haspopup="menu" title="Import or export MIDI files" onClick={midiMenu}>MIDI ▾</button>
      </div>
      <div className="nt-main">
        <Library entries={entries} open={pattern?.id} bar={bar} colour={colour} renaming={renaming} edit={openPattern} menu={patternMenu} create={newPattern}
          rename={(which, name) => { setRenaming(undefined); const p = patternAt(project, which); if (p && name) run(rename(p, name)) }} />
        {pattern && layer
          ? <Surface key={`${track} ${drums}`} title={nameOf(pattern)} id={pattern.id} notes={shown} picked={taken ? nobody : shownPicked} length={length} bar={bar} colour={colour} grid={grid} rows={rows} pad={pad} silent={silent}
              head={() => inside(studio.now())} show={setDraft} keep={d => keep(d)} pick={p => pick(p)} locked={!!taken}
              strike={(pitch, v) => press(`mouse ${pitch}`, pitch, v)} lift={pitch => release(`mouse ${pitch}`, pitch)}
              seek={at => { const beat = placement && onTrack(at, placement, pattern); if (beat !== undefined) studio.seek(tempo.seconds(starts + beat)) }}
              rowMenu={rowMenu} noteMenu={noteMenu} say={say} firstLetter={firstLetter} />
          : <div className="nt-scroll nt-start">
              {!layer ? <p>No track plays notes yet. Add an instrument or a drum track, or import a MIDI file.</p>
                : loose ? <><p>{nameOf(layer)} has {things(loose)} outside of any pattern.</p><button className="button" onClick={() => { const made = gather(project, track, layer, tempo); if (made) { run(made); studio.select({ layer: track, items: [`${track}/source/placements/${made.placement}`] }) } }}>Make them a pattern, to edit them here</button></>
                : <><p>{nameOf(layer)} is empty.</p><button className="button" onClick={newPattern}>Start a pattern</button></>}
            </div>}
      </div>
      <div className="nt-said" ref={said} role="status" hidden />
    </div>
  )
}
