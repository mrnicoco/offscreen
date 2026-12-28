// How the timeline is looked at: the zoom, what is open, the grid, and what a hand is doing right now.
import { keep, kept } from '../core/keep.ts'
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import type { Grid, Tempo } from '../core/time.ts'
import type { Part, Row } from './rows.ts'

export const head = 232, ruler = 80  // the size of the names at the left and of the ruler at the top
export const heights = { group: 34, track: 48, layer: 30, bus: 34, lane: 76 }
export type Snap = Grid | 'bar'
export type Box = { left: number; top: number; width: number; height: number }

type View = {
  zoom: number                    // pixels for a second
  from: number; to: number        // the pixels that are drawn, somewhat more than what is seen
  open: Record<string, boolean>
  grid: Snap
  line: number | null             // the second that the hand snaps to
  box: Box | null                 // a rectangle that selects
  ghost: { row: string; start: number; end: number; name: string } | null  // where something would land
  insert: { at: string; where: 'before' | 'after' | 'into' } | null  // where a row would land
  renaming: string | null
}
export const view = new Store<View>({ zoom: 40, from: 0, to: 3000, open: {}, grid: kept<Snap>('snap', 'bar'), line: null, box: null, ghost: null, insert: null, renaming: null })

export const grids: { grid: Snap; name: string }[] = [
  { grid: 'bar', name: 'Bar' }, { grid: 1, name: 'Beat' }, { grid: 0.5, name: '1/8' }, { grid: 0.25, name: '1/16' }, { grid: 'frame', name: 'Frame' }, { grid: 'off', name: 'Off' },
]
export function setGrid(grid: Snap) { keep('snap', grid); view.set({ grid }) }

// What is on the timeline at this moment, for the hands. Timeline.tsx fills it on every drawing.
export const table: { scroll: HTMLElement | null; rows: Row[]; parts: Map<string, Part[]>; tempo: Tempo } = { scroll: null, rows: [], parts: new Map(), tempo: null as unknown as Tempo }
export const allParts = () => [...table.parts.values()].flat()
export const partAt = (at: string) => allParts().find(p => p.at === at)
export const selectedParts = () => { const items = new Set(studio.state.selection.items), seen = new Set<string>(); return allParts().filter(p => items.has(p.at) && !seen.has(p.at) && seen.add(p.at)) }

export const secondsAt = (clientX: number) => {
  const { scroll } = table, left = scroll!.getBoundingClientRect().left
  return Math.max(0, (clientX - left - head + scroll!.scrollLeft) / view.state.zoom)
}

// The nearest place that means something: the grid, the playhead, the loop, a scene, or the edge of another part.
export function snapped(seconds: number, free = false, without: ReadonlySet<string> = new Set()): number {
  if (free) { view.set({ line: null }); return seconds }
  const { zoom, grid } = view.state, { project, loop } = studio.state, reach = 7 / zoom
  let best = table.tempo.snap(seconds, grid), near = grid === 'off' ? reach : Infinity
  const offer = (at: number) => { const d = Math.abs(at - seconds); if (d < reach && d < near) { best = at; near = d } }
  offer(0); offer(studio.now()); offer(project!.length_seconds)
  if (loop.to > loop.from) { offer(loop.from); offer(loop.to) }
  for (const m of project!.markers ?? []) offer(m.at_seconds)
  for (const p of allParts()) if (!without.has(p.at)) { offer(p.start); offer(p.end) }
  view.set({ line: best === seconds && grid === 'off' ? null : best })
  return best
}

// Changes the zoom, and keeps the second under `clientX` where it is.
export let anchor: { seconds: number; x: number } | null = null
export const dropAnchor = () => { const a = anchor; anchor = null; return a }
export function zoomTo(zoom: number, clientX?: number) {
  const { scroll } = table
  if (!scroll) return
  const r = scroll.getBoundingClientRect(), wide = r.width - head, x = clientX === undefined ? wide / 2 : Math.min(wide, Math.max(0, clientX - r.left - head))
  const least = Math.min(4, (wide - 20) / studio.state.project!.length_seconds)
  anchor = { seconds: (scroll.scrollLeft + x) / view.state.zoom, x }
  view.set({ zoom: Math.min(2400, Math.max(least, zoom)) })
}
// Shows a stretch of time over the whole width.
export function showTime(from: number, to: number) {
  const wide = table.scroll!.clientWidth - head - 24
  anchor = { seconds: from, x: 12 }
  view.set({ zoom: Math.min(2400, wide / Math.max(0.05, to - from)) })
}
