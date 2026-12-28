// What the mouse does on the timeline. Every drag is one edit in the end, and Escape takes it back.
import { type Pull, pull } from '../core/drag.ts'
import { studio } from '../core/studio.ts'
import type { Op, Project } from '../core/types.ts'
import { create, isDrums, kindOf } from '../notes/patterns.ts'
import { addClip, asClip, copyTo, fade, gain, moveSound, moveTo, toTrack, trimEnd, trimStart } from './parts.ts'
import { moveTrack } from './moveTrack.ts'
import { layerAt, type Part, playsNotes, type Row, title } from './rows.ts'
import { head, partAt, selectedParts, secondsAt, snapped, table, view } from './view.ts'
import { lasts } from './waves.ts'

type Down = { clientX: number; clientY: number; pointerId: number; button: number; shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean; preventDefault(): void }
const free = (e: { metaKey: boolean; ctrlKey: boolean }) => e.metaKey || e.ctrlKey
const cursor = (name?: 'ew' | 'ns' | 'grab') => { if (name) document.documentElement.dataset.cursor = name; else delete document.documentElement.dataset.cursor }
export const count = (parts: Part[]) => (parts.length === 1 ? parts[0]!.name || title(layerAt(studio.state.project!, parts[0]!.track)!) : `${parts.length} clips`)

// Follows the mouse in seconds of the film, and scrolls when it comes close to an edge.
export function pullTime(e: Down, how: Omit<Pull, 'move'> & { move(seconds: number, event: PointerEvent, dx: number, dy: number): void; cursor?: 'ew' | 'ns' | 'grab' }) {
  const scroll = table.scroll!
  let last: PointerEvent | undefined, left = scroll.scrollLeft, timer = 0
  const from = secondsAt(e.clientX), first = left
  const run = () => how.move(secondsAt(last!.clientX) - from, last!, last!.clientX - e.clientX + scroll.scrollLeft - first, last!.clientY - e.clientY)
  const tick = () => {
    timer = requestAnimationFrame(tick)
    if (!last) return
    const r = scroll.getBoundingClientRect(), over = last.clientX > r.right - 28 ? last.clientX - r.right + 28 : last.clientX < r.left + head + 14 ? last.clientX - r.left - head - 14 : 0
    if (over) { scroll.scrollLeft += Math.max(-30, Math.min(30, over / 2)); if (scroll.scrollLeft !== left) { left = scroll.scrollLeft; run() } }
  }
  const stop = () => { cancelAnimationFrame(timer); cursor(); view.set({ line: null }) }
  pull(e, {
    move(_dx, _dy, event) { if (!last) { cursor(how.cursor ?? 'ew'); timer = requestAnimationFrame(tick) } last = event; run() },
    end(moved, event) { stop(); how.end(moved, event) },
    cancel() { stop(); how.cancel?.() },
  })
}

export function choose(part: Part, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) {
  const { items } = studio.state.selection, has = items.includes(part.at), more = e.shiftKey || free(e)
  if (more) studio.select({ layer: part.track, setting: null, items: has ? items.filter(i => i !== part.at) : [...items, part.at] })
  else if (!has || studio.state.selection.layer !== part.track) studio.select({ layer: part.track, setting: null, items: has ? items : [part.at] })
}

// ----- Moving and copying -----

export function dragPart(e: Down, part: Part) {
  const more = e.shiftKey || free(e), before = studio.state.selection.items.includes(part.at)
  choose(part, e)
  if (more && before) return
  const g = studio.gesture(), start: Project = g.base(), tempo = table.tempo, copy = e.altKey
  const parts = selectedParts(), moving = parts.length ? parts : [part], own = new Set(moving.map(p => p.at)), first = Math.min(...moving.map(p => p.start))
  const patterns = moving.every(p => p.kind === 'placement')
  let items: string[] = [], where = part.track, sideways = false, steps: Op[] = []
  pullTime(e, {
    cursor: 'grab',
    move(by, event, dx, dy) {
      sideways ||= Math.abs(dx) > 5 || Math.abs(dy) < 8
      const d = Math.max(-first, sideways ? snapped(part.start + by, free(event), copy ? undefined : own) - part.start : 0)
      const row = patterns && Math.abs(dy) > 14 ? rowUnder(event) : undefined
      where = row && accepts(row, moving, start) ? row.at : part.track
      const elsewhere = where !== part.track
      items = []; steps = []
      if (copy) {
        const clips = moving.map(p => asClip(p, start)), base = clips.flatMap(c => c.ops), made = copyTo(after(start, base), tempo, clips.map(({ part: p }) => ({ part: p, start: p.start + d, ...(elsewhere ? { to: where } : {}) })))
        steps = [...base, ...made.ops]; items = made.items
      } else if (elsewhere) for (const p of moving) {
        const made = toTrack(after(start, steps), tempo, p, p.start + d, where)
        steps.push(...made.ops); items.push(made.item)
      } else for (const p of moving) { steps.push(p.kind === 'sound' ? moveSound(p, layerAt(start, p.track)!, d) : moveTo(p, p.start + d, tempo)); items.push(p.at) }
      g.update(d || elsewhere || copy ? steps : [])
    },
    end(moved) {
      if (!moved) { g.cancel(); if (before && !more) studio.select({ layer: part.track, setting: null, items: [part.at] }); return }
      if (!steps.length || (!copy && where === part.track && partAt(part.at)?.start === part.start)) return g.cancel()
      g.commit(`${copy ? 'Copied' : 'Moved'} ${count(moving)}${where !== part.track ? ` to ${title(layerAt(start, where)!)}` : ''}`)
      studio.select({ layer: where, items })
    },
    cancel: () => g.cancel(),
  })
}
export function after(project: Project, ops: Op[]): Project {
  return ops.length ? studio.preview(project, ops) : project
}
export function rowUnder(e: { clientX: number; clientY: number }): Row | undefined {
  const el = document.elementsFromPoint(e.clientX, e.clientY).map(x => x.closest<HTMLElement>('[data-row]')).find(Boolean)
  return table.rows.find(r => r.at === el?.dataset.row)
}
// Notes fit on any instrument, and drum patterns only on drums.
const accepts = (row: Row, moving: Part[], project: Project) => playsNotes(row.layer) && row.layer.key === undefined && moving.every(p => isDrums(layerAt(project, p.track)!) === isDrums(row.layer))
export const fits = (row: Row | undefined, pattern: string) => {
  if (!row || !playsNotes(row.layer)) return false
  const kind = kindOf(studio.state.project!, pattern)
  return kind === 'any' || (kind === 'drums') === isDrums(row.layer)
}

// ----- Edges, fades and the level of a clip -----

export type Handle = 'start' | 'end' | 'in' | 'out' | 'gain'

export function dragHandle(e: Down, handle: Handle, part: Part) {
  if (!studio.state.selection.items.includes(part.at)) studio.select({ layer: part.track, setting: null, items: [part.at] })
  const g = studio.gesture(), start = g.base(), tempo = table.tempo, chosen = selectedParts(), all = chosen.some(p => p.at === part.at) ? chosen : [part]
  const clips = all.map(p => asClip(p, start)), base = clips.flatMap(c => c.ops), own = new Set(all.map(p => p.at))
  const name = { start: 'Trimmed', end: 'Trimmed', in: 'Fade in of', out: 'Fade out of', gain: 'Level of' }[handle]
  pullTime(e, {
    cursor: handle === 'gain' ? 'ns' : 'ew',
    move(by, event, _dx, dy) {
      const ops = [...base]
      if (handle === 'gain') for (const { part: p } of clips) ops.push(...gain(p, p.gain - dy * (event.shiftKey ? 0.04 : 0.2)))
      else if (handle === 'in' || handle === 'out') {
        const sign = handle === 'in' ? 1 : -1
        for (const { part: p } of clips) ops.push(...fade(p, handle, (handle === 'in' ? p.fadeIn : p.fadeOut) + sign * by))
      } else {
        const edge = handle === 'start' ? part.start : part.end, d = snapped(edge + by, free(event), own) - edge
        for (const { part: p } of clips) ops.push(...(handle === 'start' ? trimStart(p, p.start + d, tempo) : trimEnd(p, p.end + d, tempo, p.kind === 'clip' ? p.zero + lasts(p.track, layerAt(start, p.track)!) : Infinity)))
      }
      g.update(ops)
    },
    end(moved) {
      if (!moved) return g.cancel()
      g.commit(`${name} ${count(all)}`)
      studio.select({ items: clips.map(c => c.part.at) })
    },
    cancel: () => g.cancel(),
  })
}
export function resetHandle(handle: Handle, part: Part) {
  const { part: p, ops } = asClip(part, studio.state.project!), tempo = table.tempo
  if (handle === 'gain' && p.gain) studio.edit(`Level of ${count([p])} back to 0 dB`, [...ops, ...gain(p, 0)])
  if (handle === 'in' || handle === 'out') studio.edit(`No fade ${handle} on ${count([p])}`, [...ops, ...fade(p, handle, 0)])
  if (handle === 'end' && p.kind === 'clip' && !p.open) studio.edit(`Full length of ${count([p])}`, trimEnd({ ...p, fadeOut: 0 }, Infinity, tempo, 0))
}

// ----- The empty places -----

export function pressEmpty(e: Down, row: Row | undefined) {
  const content = table.scroll!.firstElementChild!, old = e.shiftKey ? studio.state.selection.items : []
  const r0 = content.getBoundingClientRect(), x0 = e.clientX - r0.left, y0 = e.clientY - r0.top
  pullTime(e, {
    move(_by, event) {
      const r = content.getBoundingClientRect(), x = Math.max(head, event.clientX - r.left), y = event.clientY - r.top
      const box = { left: Math.min(x0, x), top: Math.min(y0, y), width: Math.abs(x - x0), height: Math.abs(y - y0) }
      view.set({ box })
      const inside = new Set(old), here = { left: box.left + r.left, right: box.left + box.width + r.left, top: box.top + r.top, bottom: box.top + box.height + r.top }
      for (const el of content.querySelectorAll<HTMLElement>('[data-part]')) {
        const p = el.getBoundingClientRect()
        if (p.left < here.right && p.right > here.left && p.top < here.bottom && p.bottom > here.top) inside.add(el.dataset.part!)
      }
      const items = [...inside], now = studio.state.selection.items
      if (items.length !== now.length || items.some((x, i) => x !== now[i])) studio.select({ items, setting: null })
    },
    end(moved, event) {
      view.set({ box: null })
      if (!moved) { studio.select({ items: [], setting: null, ...(row ? { layer: row.at } : {}) }); studio.seek(table.tempo.frame(secondsAt(event.clientX))) }
    },
    cancel() { view.set({ box: null }); studio.select({ items: old }) },
  })
}

// A double-click puts something there: the sound of the track once more, or a new pattern.
export function makeAt(row: Row, seconds: number, freely: boolean) {
  const project = studio.state.project!, zero = row.runs[0]?.zero ?? 0, layer = row.layer
  if (row.kind === 'layer' || row.kind === 'bus' || row.kind === 'group') return
  if (playsNotes(layer)) {
    const { tempo } = table, bar = tempo.bar(tempo.beats(seconds)), made = create(project, title(layer), bar.beats, { track: row.at, layer, beat: Math.max(0, bar.beat - tempo.beats(zero)) })
    studio.edit(made.label, made.ops)
    if (made.placement) studio.select({ layer: row.at, setting: null, items: [`${row.at}/source/placements/${made.placement}`] })
    return studio.show('notes')
  }
  const { ops, item } = addClip(layer, row.at, snapped(seconds, freely), zero)
  view.set({ line: null })
  studio.edit(`${title(layer)} once more`, ops)
  studio.select({ layer: row.at, setting: null, items: [item] })
}

// ----- The ruler and the loop -----

export function scrub(e: Down) {
  const go = (event: { clientX: number }) => studio.seek(table.tempo.frame(secondsAt(event.clientX)))
  go(e)
  pullTime(e, { move: (_by, event) => go(event), end() {} })
}

export function dragLoop(e: Down, what: 'new' | 'move' | 'from' | 'to') {
  const old = studio.state.loop, at = secondsAt(e.clientX)
  const body = what === 'move'
  if (body && !old.on) what = 'new'  // a loop that is off does not stand in the way of a new one
  let range = { from: old.from, to: old.to }
  pullTime(e, {
    cursor: what === 'move' ? 'grab' : 'ew',
    move(by, event) {
      const f = free(event)
      if (what === 'new') { const a = snapped(at, f), b = snapped(at + by, f); range = { from: Math.min(a, b), to: Math.max(a, b) } }
      if (what === 'move') { const from = Math.max(0, Math.min(snapped(old.from + by, f), studio.state.project!.length_seconds - (old.to - old.from))); range = { from, to: from + old.to - old.from } }
      if (what === 'from') range = { from: Math.min(snapped(old.from + by, f), old.to - 0.02), to: old.to }
      if (what === 'to') range = { from: old.from, to: Math.max(snapped(old.to + by, f), old.from + 0.02) }
      studio.setLoop({ ...range, on: range.to > range.from }, false)
    },
    end(moved) {
      if (!moved) { if (what !== 'new' || body) studio.setLoop({ on: !old.on }); else studio.seek(table.tempo.frame(at)) } else studio.setLoop({ ...range, on: range.to > range.from })
    },
    cancel: () => studio.setLoop(old),
  })
}

// ----- Rows -----

// Drags a row up or down among the others that share its place.
// A track goes between the others, or into a group. A layer stays in its track.
export function dragRow(e: Down, row: Row, click: () => void) {
  const above = (at: string) => at.slice(0, Math.max(0, at.lastIndexOf('/'))), free = row.kind !== 'layer'
  let target: { into: string; before?: string } | undefined
  const after = (into: string, id: string): typeof target => {
    const list = (into ? layerAt(studio.state.project!, into)!.children! : studio.state.project!.tracks).map(l => l.id), next = list[list.indexOf(id) + 1]
    return { into, ...(next === undefined ? {} : { before: next }) }
  }
  pull(e, {
    move(_dx, _dy, event) {
      cursor('grab')
      target = undefined
      let insert: typeof view.state.insert = null
      const seen = table.rows.filter(r => (free ? r.kind !== 'layer' && r.at !== row.at && !r.at.startsWith(`${row.at}/`) : above(r.at) === above(row.at)))
      for (const r of seen) {
        const el = document.querySelector(`[data-row="${CSS.escape(r.at)}"]`)?.getBoundingClientRect()
        if (!el) continue
        const part = (event.clientY - el.top) / el.height
        if (part > 1 && r !== seen.at(-1)) continue
        const group = free && r.kind === 'group', full = group && r.open && !!r.layer.children?.length
        if (group && !full && part > 0.25 && part < 0.75) { target = { into: r.at }; insert = { at: r.at, where: 'into' } }
        else if (full && part > 0.4 && part <= 1) { target = { into: r.at, before: r.layer.children![0]!.id }; insert = { at: r.at, where: 'after' } }
        else if (part < 0.5) { target = { into: above(r.at), before: r.layer.id }; insert = { at: r.at, where: 'before' } }
        // Below everything is outside of every group.
        else { const out = free && part > 1; target = out ? { into: '' } : after(above(r.at), r.layer.id); insert = { at: r.at, where: 'after' } }
        break
      }
      view.set({ insert })
    },
    end(moved) {
      cursor(); view.set({ insert: null })
      if (!moved) return click()
      if (!target || (target.into === above(row.at) && (target.before === row.layer.id || after(target.into, row.layer.id)!.before === target.before))) return
      const made = moveTrack(studio.state.project!, row.at, target.into, target.before)
      if (!made) return
      studio.edit(`Moved ${title(row.layer)}`, made.ops)
      studio.select({ layer: made.at, setting: null, items: [] })
    },
    cancel() { cursor(); view.set({ insert: null }) },
  })
}
export const rename = (at: string, name: string) => { if (name.trim()) studio.edit(`Renamed to ${name.trim()}`, [{ op: 'set', at: `${at}/name`, value: name.trim() }]) }
export const sameTrack = (parts: Part[]) => new Set(parts.map(p => p.track)).size === 1
