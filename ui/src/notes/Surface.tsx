// The table where notes and drum hits are drawn: names on the left, time to the right, strength below.
// It knows nothing about the project. It shows the notes it is given, and hands back a new list after each gesture.
import { solid } from '../core/colour.ts'
import { memo, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { pull } from '../core/drag.ts'
import { onFrame } from '../core/frame.ts'
import { hitAt, moveHits, paint, type Row } from './drums.ts'
import { onGrid, snap, stepAt, stepOf, type Grid } from './grid.ts'
import { add, beatOf, beatsOf, clamp, copy, highest, lengthen, move, pitchName, pitchOf, remove, shortest, strengthen, tidy, velocityOf, within, type Edited, type Note } from './notes.ts'
import { letterFor } from './recorder.ts'

export type Draft = Edited & { label?: string }
type Props = {
  title: string
  id: string
  /** While recording, a press only plays. */
  locked: boolean
  notes: Note[]; picked: ReadonlySet<number>; length: number; bar: number; colour: string
  grid: Grid
  /** The rows of a drum track, or nothing for a keyboard. */
  rows?: Row[]
  /** The row whose strengths are shown. */
  pad?: number
  silent: ReadonlySet<string>
  /** Where the playhead is in the pattern. */
  head: () => number | undefined
  show: (draft: Draft | undefined) => void
  keep: (draft: Draft) => void
  pick: (picked: Set<number>) => void
  strike: (pitch: number, velocity: number) => void
  lift: (pitch: number) => void
  seek: (inside: number) => void
  rowMenu: (row: Row, e: MouseEvent<HTMLElement>) => void
  noteMenu: (e: MouseEvent<HTMLElement>) => void
  say: (words: string | undefined) => void
  /** The pitch of the letter A. */
  firstLetter: number
}

const black = new Set([1, 3, 6, 8, 10])
// The rows of the black keys, for one octave from the highest key down.
const shades = `linear-gradient(${Array.from({ length: 12 }, (_, i) => `${black.has((highest - i) % 12) ? 'color-mix(in srgb, var(--ink) 5%, transparent)' : 'transparent'} ${(i / 12) * 100}% ${((i + 1) / 12) * 100}%`).join(',')})`
const percent = (v: number) => `${Math.round(v * 100)} %`

export function Surface(p: Props) {
  const { notes, picked, length, grid, rows, bar } = p, drums = rows !== undefined
  const scroller = useRef<HTMLDivElement>(null), headEl = useRef<HTMLDivElement>(null), latest = useRef(p)
  useLayoutEffect(() => { latest.current = p })
  const side = drums ? 208 : 78, high = drums ? 27 : 15, count = drums ? rows.length : highest + 1
  const [room, setRoom] = useState({ left: 0, width: 900, top: 0, height: 300 }), [zoom, setZoom] = useState<number>()
  const wide = zoom ?? clamp((room.width - side - 12) / length, 32, drums ? 232 : 176)  // pixels for one beat
  const step = stepOf(grid), cell = step * wide, across = Math.ceil(length * wide)
  const lastLength = useRef(0.5), lastPress = useRef({ at: 0, note: undefined as Note | undefined }), box = useRef<HTMLDivElement>(null)

  const rowOf = (n: Note) => (drums ? rows.findIndex(r => r.key === pitchOf(n.pitch)) : highest - Math.round(pitchOf(n.pitch)))
  const keyAt = (row: number) => (drums ? rows[clamp(row, 0, count - 1)]!.key : highest - clamp(row, 0, count - 1))
  const nameAt = (key: number) => (drums ? rows.find(r => r.key === key)?.name ?? `Key ${key}` : pitchName(key))
  const place = (beat: number) => { const whole = Math.floor(beat + 1e-6), b = Math.floor(whole / bar); return `bar ${b + 1}, beat ${Number((beat - b * bar + 1).toFixed(2))}` }

  // Only what can be seen is drawn, so a long pattern stays quick.
  useLayoutEffect(() => {
    const el = scroller.current!
    const look = () => setRoom(r => {
      const now = { left: el.scrollLeft, width: el.clientWidth, top: el.scrollTop, height: el.clientHeight }
      return Math.abs(now.left - r.left) < 80 && Math.abs(now.top - r.top) < 60 && now.width === r.width && now.height === r.height ? r : now
    })
    look()
    const watch = new ResizeObserver(look)
    watch.observe(el); el.addEventListener('scroll', look, { passive: true })
    return () => { watch.disconnect(); el.removeEventListener('scroll', look) }
  }, [])

  // A keyboard has 128 keys, so it opens where the notes are.
  useLayoutEffect(() => {
    const el = scroller.current!
    if (drums) { el.scrollTop = 0; return }
    const pitches = notes.map(n => pitchOf(n.pitch)), middle = pitches.length ? (Math.min(...pitches) + Math.max(...pitches)) / 2 : 62
    el.scrollTop = (highest - middle + 0.5) * high - (el.clientHeight - 74) / 2
  }, [p.id, drums])

  // Pinching, or the wheel with Ctrl, zooms around the mouse. React can't stop the page from zooming, so this listens by itself.
  const zooming = useRef({ wide, side }); zooming.current = { wide, side }
  useEffect(() => {
    const el = scroller.current!
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const { wide, side } = zooming.current, x = e.clientX - el.getBoundingClientRect().left - side
      const next = clamp(wide * Math.exp(-e.deltaY * 0.01), 6, 600), beat = (el.scrollLeft + x) / wide
      setZoom(next); zooming.current.wide = next
      requestAnimationFrame(() => { el.scrollLeft = beat * next - x })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  useEffect(() => {
    let last: string | undefined
    return onFrame(() => {
      const at = latest.current.head(), el = headEl.current
      if (!el || `${at} ${zooming.current.wide}` === last) return
      last = `${at} ${zooming.current.wide}`
      el.style.display = at === undefined ? 'none' : ''
      if (at !== undefined) el.style.transform = `translateX(${at * zooming.current.wide}px)`
    })
  }, [])

  const spot = (e: { clientX: number; clientY: number }, el: Element) => {
    const r = el.getBoundingClientRect()
    return { beat: (e.clientX - r.left) / wide, row: Math.floor((e.clientY - r.top) / high) }
  }
  const free = (e: { metaKey: boolean; ctrlKey: boolean }) => e.metaKey || e.ctrlKey
  const several = (n: number, one: string, more: string) => (n === 1 ? one : `${n} ${more}`)
  const things = (n: number) => (drums ? several(n, 'a hit', 'hits') : several(n, 'a note', 'notes'))
  const drag = (e: PointerEvent, how: { move: (dx: number, dy: number, e: globalThis.PointerEvent) => Draft | undefined; click?: () => Draft | undefined; start?: Draft }) => {
    let draft = how.start
    pull(e, {
      move: (dx, dy, q) => { const next = how.move(dx, dy, q); if (next) { draft = next; latest.current.show(next) } },
      end: moved => { latest.current.say(undefined); const done = moved ? draft : how.click ? how.click() : draft; if (done) latest.current.keep(done); else latest.current.show(undefined) },
      cancel: () => { latest.current.say(undefined); latest.current.show(undefined) },
    })
  }

  function dragNotes(e: PointerEvent, index: number, chosen: ReadonlySet<number>, edge: boolean, click?: () => Draft | undefined) {
    const lead = notes[index]!, from = beatOf(lead), base = chosen
    drag(e, {
      click,
      move(dx, dy, q) {
        const by = dx / wide
        if (edge) {
          const end = Math.max(from + shortest, snap(from + beatsOf(lead) + by, grid, free(q))), change = end - from - beatsOf(lead)
          const out = lengthen(notes, base, change)
          lastLength.current = Math.max(shortest, beatsOf(lead) + change)
          p.say(`Length ${Number(lastLength.current.toFixed(2))} beats`)
          return { ...out, label: `Changed the length of ${things(base.size)}` }
        }
        // With Alt the first ones stay, and the copies move.
        const start = q.altKey ? copy(notes, base) : { notes, picked: base }
        const beats = Math.abs(dx) > 3 ? snap(from + by, grid, free(q)) - from : 0, down = Math.round(dy / high)
        const out = drums ? moveHits(start.notes, start.picked, { beats, rows: down }, rows, length) : move(start.notes, start.picked, { beats, pitch: -down }, length)
        const now = out.notes[q.altKey ? notes.length + [...base].sort((a, b) => a - b).indexOf(index) : index]!
        p.say(`${nameAt(pitchOf(now.pitch))}, ${place(beatOf(now))}`)
        return { ...out, label: `${q.altKey ? 'Copied' : 'Moved'} ${things(base.size)}` }
      },
    })
  }

  function select(e: PointerEvent<HTMLElement>, click: () => void) {
    const el = e.currentTarget, a = spot(e, el), r = el.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top
    pull(e, {
      move(_dx, _dy, q) {
        const b = spot(q, el), top = Math.min(a.row, b.row), bottom = Math.max(a.row, b.row), from = Math.min(a.beat, b.beat), to = Math.max(a.beat, b.beat)
        const x2 = q.clientX - r.left, y2 = q.clientY - r.top, s = box.current!.style
        s.display = 'block'; s.left = `${Math.min(x, x2)}px`; s.top = `${Math.min(y, y2)}px`; s.width = `${Math.abs(x2 - x)}px`; s.height = `${Math.abs(y2 - y)}px`
        p.pick(drums ? new Set(notes.flatMap((n, i) => { const row = rowOf(n); return row >= top && row <= bottom && beatOf(n) < to && beatOf(n) + Math.min(beatsOf(n), step) > from ? [i] : [] }))
          : within(notes, { from, to, low: keyAt(bottom), high: keyAt(top) }))
      },
      end(moved) { box.current!.style.display = 'none'; if (!moved) click() },
      cancel() { box.current!.style.display = 'none' },
    })
  }

  function press(e: PointerEvent<HTMLDivElement>) {
    if (e.button || !count || p.locked) return
    const { beat, row } = spot(e, e.currentTarget), key = keyAt(row), target = e.target as HTMLElement
    const index = target.dataset.note !== undefined ? Number(target.dataset.note) : drums ? hitAt(notes, key, beat, grid) : -1, note = notes[index]
    const before = lastPress.current, twice = note !== undefined && before.note === note && e.timeStamp - before.at < 350
    lastPress.current = { at: e.timeStamp, note }

    if (e.shiftKey) return select(e, note ? () => { const next = new Set(picked); if (!next.delete(index)) next.add(index); p.pick(next) } : () => p.pick(new Set()))
    if (note && !drums) {
      if (twice) return p.keep({ ...remove(notes, new Set([index])), label: 'Removed a note' })
      const chosen = picked.has(index) ? picked : new Set([index])
      p.pick(new Set(chosen)); p.strike(pitchOf(note.pitch), velocityOf(note))
      window.addEventListener('pointerup', () => p.lift(pitchOf(note.pitch)), { once: true })
      return dragNotes(e, index, chosen, target.dataset.edge !== undefined, () => undefined)
    }
    if (note) {
      if (picked.size > 1 && picked.has(index)) return dragNotes(e, index, picked, false, () => undefined)
      // A click takes the hit away. Up and down is its strength, left and right its place.
      const only = new Set([index]), was = velocityOf(note)
      let way: 'strength' | 'place' | undefined
      return drag(e, {
        click: () => ({ ...remove(notes, only), label: 'Removed a hit' }),
        move(dx, dy, q) {
          way ??= Math.abs(dy) > Math.abs(dx) ? 'strength' : 'place'
          if (way === 'strength') { const out = strengthen(notes, only, () => was - dy / 90); p.say(`Strength ${percent(velocityOf(out.notes[index]!))}`); return { ...out, label: 'Changed the strength of a hit' } }
          const start = q.altKey ? copy(notes, only) : { notes, picked: only }, beats = snap(beatOf(note) + dx / wide, grid, free(q)) - beatOf(note)
          const out = move(start.notes, start.picked, { beats, pitch: 0 }, length)
          p.say(`${nameAt(key)}, ${place(beatOf(out.notes[q.altKey ? notes.length : index]!))}`)
          return { ...out, label: `${q.altKey ? 'Copied' : 'Moved'} a hit` }
        },
      })
    }
    if (drums) {
      const el = e.currentTarget, first = stepAt(beat, grid), draw = (to: number): Draft => { const out = paint(notes, key, first, to, grid, length); return { ...out, label: `Added ${things(out.picked.size)}` } }
      const start = draw(first)
      p.show(start); p.strike(key, 0.8)
      return drag(e, { start, move: (_x, _y, q) => draw(stepAt(spot(q, el).beat, grid)) })
    }
    const start = clamp(grid.snap && !free(e) ? tidy(stepAt(beat, grid) * step) : tidy(beat), 0, length - shortest), long = Math.min(lastLength.current, length - start)
    const draw = (beats: number): Draft => ({ ...add(notes, [{ beat: start, beats, pitch: key, velocity: 0.8 }]), label: 'Added a note' }), first = draw(long)
    p.show(first); p.strike(key, 0.8)
    window.addEventListener('pointerup', () => p.lift(key), { once: true })
    drag(e, {
      start: first,
      move(dx, _dy, q) {
        const beats = tidy(clamp(snap(start + long + dx / wide, grid, free(q)) - start, grid.snap && !free(q) ? Math.min(step, length - start) : shortest, length - start))
        lastLength.current = beats
        p.say(`Length ${Number(beats.toFixed(2))} beats`)
        return draw(beats)
      },
    })
  }

  // Drawing across the strengths sets each note that the mouse passes, also when it moves fast.
  function pressStrength(e: PointerEvent<HTMLDivElement>) {
    if (e.button || p.locked) return
    const el = e.currentTarget, near = Math.max(6 / wide, Math.min(step, 0.25) / 2)
    let draft: Edited = { notes, picked: new Set(picked) }, before: { beat: number; v: number } | undefined, touched = false
    const draw = (q: { clientX: number; clientY: number }): Draft | undefined => {
      const r = el.getBoundingClientRect(), now = { beat: (q.clientX - r.left) / wide, v: clamp(1 - (q.clientY - r.top - 3) / (r.height - 6), 0.05, 1) }, from = before ?? now
      const low = Math.min(from.beat, now.beat) - near, up = Math.max(from.beat, now.beat) + near
      const hit = new Set(draft.notes.flatMap((n, i) => { const at = beatOf(n) + (drums ? Math.min(step, 0.25) / 2 : 4 / wide); return at >= low && at <= up && (!drums || pitchOf(n.pitch) === p.pad) && (picked.size < 2 || picked.has(i)) ? [i] : [] }))
      before = now
      if (!hit.size) return touched ? { ...draft, label: 'Changed strengths' } : undefined
      touched = true
      draft = { notes: draft.notes.map((n, i) => {
        if (!hit.has(i)) return n
        const along = now.beat === from.beat ? 1 : clamp((beatOf(n) - from.beat) / (now.beat - from.beat), 0, 1)
        return strengthen([n], new Set([0]), () => from.v + (now.v - from.v) * along).notes[0]!
      }), picked: draft.picked }
      p.say(`Strength ${percent(now.v)}`)
      return { ...draft, label: 'Changed strengths' }
    }
    const start = draw(e)
    if (start) p.show(start)
    drag(e, { start, move: (_x, _y, q) => draw(q) })
  }

  function pressRuler(e: PointerEvent<HTMLDivElement>) {
    if (e.button) return
    const el = e.currentTarget, go = (q: { clientX: number }) => p.seek(clamp((q.clientX - el.getBoundingClientRect().left) / wide, 0, length - 1e-3))
    go(e)
    pull(e, { move: (_x, _y, q) => go(q), end() {}, cancel() {} })
  }

  const from = (room.left - 200) / wide, to = (room.left + room.width + 200) / wide, top = Math.floor(room.top / high) - 6, bottom = Math.ceil((room.top + room.height) / high) + 6
  const seen = notes.flatMap((n, i) => {
    const beat = beatOf(n), row = rowOf(n)
    return beat < length && beat < to && beat + beatsOf(n) > from && row >= top && row <= bottom ? [{ n, i, beat, row }] : []
  })
  const ticks: { beat: number; name: string; strong: boolean }[] = [], unit = wide >= 30 ? 1 : bar, every = Math.max(1, Math.ceil(34 / (unit * wide)))
  for (let k = Math.max(0, Math.floor(from / unit)); k * unit < Math.min(length, to); ++k) {
    const beat = k * unit, b = Math.floor(beat / bar + 1e-6), into = beat - b * bar, strong = into < 1e-6
    if (strong ? unit === 1 || b % every === 0 : wide >= 44) ticks.push({ beat, strong, name: strong ? `${b + 1}` : `${b + 1}.${Math.floor(into + 1e-6) + 1}` })
  }
  const lines = drums
    ? { backgroundImage: 'linear-gradient(var(--nt-gap) 3px, transparent 3px), linear-gradient(90deg, var(--nt-gap) 3px, transparent 3px), linear-gradient(90deg, var(--nt-square) 50%, var(--nt-square-2) 50%)', backgroundSize: `100% ${high}px, ${cell}px 100%, ${2 * wide}px 100%` }
    : { backgroundImage: `linear-gradient(90deg, var(--nt-bar) 1px, transparent 1px), linear-gradient(90deg, var(--nt-beat) 1px, transparent 1px), linear-gradient(90deg, ${cell > 5 ? 'var(--nt-step)' : 'transparent'} 1px, transparent 1px), linear-gradient(var(--nt-step) 1px, transparent 1px)`, backgroundSize: `${bar * wide}px 100%, ${wide}px 100%, ${cell}px 100%, 100% ${high}px` }

  return (
    <div className="nt-scroll" ref={scroller} style={{ ['--nt-colour' as string]: solid(p.colour) }}>
      <div style={{ width: side + across }}>
        <div className="nt-ruler">
          <b className="nt-corner" style={{ width: side }} title={p.title}>{p.title}</b>
          <div style={{ width: across }} onPointerDown={pressRuler} title="Click to move the playhead">
            {ticks.map(t => <span key={t.beat} className={t.strong ? 'strong' : ''} style={{ left: t.beat * wide }}>{t.name}</span>)}
          </div>
        </div>
        <div className="nt-body">
          <div className="nt-side" style={{ width: side }}>
            {drums ? <Pads rows={rows} high={high} pad={p.pad} silent={p.silent} strike={p.strike} menu={p.rowMenu} /> : <Keys high={high} first={p.firstLetter} strike={p.strike} lift={p.lift} />}
          </div>
          <div className="nt-table" data-table style={{ width: across, height: count * high, ...lines }} onPointerDown={press} onContextMenu={p.noteMenu}>
            {!drums && <div className="nt-shades" style={{ backgroundImage: shades, backgroundSize: `100% ${12 * high}px` }} />}
            {seen.map(({ n, i, beat, row }) => {
              const v = velocityOf(n), square = drums && onGrid(beat, grid)
              const width = Math.max(6, drums ? (square ? cell : Math.min(step, 0.25) * wide) - 3 : beatsOf(n) * wide - 1)
              return (
                <div key={i} data-note={i} className={`nt-note${drums ? ' hit' : ''}${picked.has(i) ? ' picked' : ''}`} title={`${nameAt(pitchOf(n.pitch))}, ${place(beat)}, ${percent(v)}`}
                  style={{ left: beat * wide + (drums ? 3 : 0), top: row * high + (drums ? 3 : 1), width, height: high - (drums ? 3 : 2), opacity: drums ? undefined : 0.5 + 0.5 * v }}>
                  {drums ? <i style={{ top: `${(1 - v) * 82}%` }} /> : <i data-note={i} data-edge="" />}
                </div>
              )
            })}
            {!notes.some(n => beatOf(n) < length) && <span className="nt-empty" style={{ left: room.left + 24, top: drums ? 12 : room.top + 12 }}>{!count ? 'This track has no pads yet.' : drums ? 'Click a square to add a hit, or press Record and play.' : 'Click to add a note, or press Record and play.'}</span>}
            <div className="nt-box" ref={box} />
            <div className="nt-head" ref={headEl} style={{ display: 'none' }} />
          </div>
        </div>
        <div className="nt-strength">
          <span className="nt-corner" style={{ width: side }}><b>{drums && p.pad !== undefined ? nameAt(p.pad) : 'Strength'}</b>{drums && <small>strength of each hit</small>}</span>
          <div style={{ width: across }} onPointerDown={pressStrength} title="Drag across to draw how strong each one is">
            {notes.map((n, i) => { const beat = beatOf(n); return beat < length && beat > from && beat < to && (!drums || pitchOf(n.pitch) === p.pad) ? <i key={i} className={picked.has(i) ? 'picked' : ''} style={{ left: beat * wide + (drums ? 3 : 0), width: drums ? Math.max(6, Math.min(step, 0.25) * wide - 5) : 7, height: percent(velocityOf(n)).replace(' ', '') }} /> : null })}
          </div>
        </div>
      </div>
    </div>
  )
}

const Keys = memo(({ high, first, strike, lift }: { high: number; first: number; strike: Props['strike']; lift: Props['lift'] }) => (
  <>{Array.from({ length: highest + 1 }, (_, i) => {
    const pitch = highest - i, letter = pitch >= first && pitch < first + 17 ? letterFor(pitch - first, false) : ''
    return (
      <button key={pitch} tabIndex={-1} data-key={pitch} className={`nt-key${black.has(pitch % 12) ? ' black' : ''}`} style={{ height: high }} title={`Play ${pitchName(pitch)}`} aria-label={`Play ${pitchName(pitch)}`}
        onPointerDown={e => { if (e.button) return; strike(pitch, 0.8); window.addEventListener('pointerup', () => lift(pitch), { once: true }) }}>
        <b>{letter}</b><span>{pitch % 12 === 0 ? pitchName(pitch) : ''}</span>
      </button>
    )
  })}</>
), (a, b) => a.high === b.high && a.first === b.first)

function Pads({ rows, high, pad, silent, strike, menu }: { rows: Row[]; high: number; pad?: number; silent: ReadonlySet<string>; strike: Props['strike']; menu: Props['rowMenu'] }) {
  return <>{rows.map((r, i) => (
    <div key={r.pad ?? r.key} className={`nt-pad${pad === r.key ? ' on' : ''}${!r.pad || silent.has(r.pad) ? ' silent' : ''}`} style={{ height: high }}>
      <button data-key={r.key} title={!r.pad ? 'No pad plays this key' : silent.has(r.pad) ? `Play ${r.name}. It is silent in this clip.` : `Play ${r.name}`} onPointerDown={e => { if (!e.button) strike(r.key, e.shiftKey ? 1 : 0.8) }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.repeat) strike(r.key, 0.8) }}><kbd>{letterFor(i, true)}</kbd><span>{r.name}</span></button>
      <button aria-haspopup="menu" aria-label={`More for ${r.name}`} title="Fill or clear this row, mute, hear it alone" onClick={e => menu(r, e)}>▾</button>
    </div>
  ))}</>
}
