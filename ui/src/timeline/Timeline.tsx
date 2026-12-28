import { solid } from '../core/colour.ts'
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { openMenu } from '../controls/menu.tsx'
import { share } from '../core/same.ts'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { useDrop } from '../core/useDrop.ts'
import { useKeys } from '../core/useKeys.ts'
import { useStudio } from '../core/useStudio.ts'
import { useTempo } from '../core/useTempo.ts'
import { nameOf } from '../core/types.ts'
import { pointedElement } from '../core/keys.ts'
import { place as placePattern } from '../notes/patterns.ts'
import { moveEffect } from '../sound/edits.ts'
import type { Obj } from '../sound/types.ts'
import { pull } from '../core/drag.ts'
import { addMenu, copyParts, cutAt, cutHere, cutOut, deleteParts, duplicate, loopParts, muteParts, openPart, partMenu, pasteParts, zoomToParts } from './actions.ts'
import { dragHandle, dragPart, fits, type Handle, makeAt, pressEmpty, resetHandle, rowUnder } from './hands.ts'
import { Lane } from './Lane.tsx'
import { Overview } from './Overview.tsx'
import { bring } from './recordings.ts'
import { RowBody, RowHead } from './Row.tsx'
import { type Part, partsOf, type Row, rowsOf, title } from './rows.ts'
import { Playhead, Ruler } from './Ruler.tsx'
import { dropAnchor, grids, head, heights, partAt, ruler, secondsAt, selectedParts, setGrid, showTime, snapped, table, view, zoomTo } from './view.ts'
import { lasts, useWaves } from './waves.ts'
import './timeline.css'

const nothing: Part[] = []

export function Timeline() {
  const project = useStudio(s => s.project)!, lanes = useStudio(s => s.lanes), waves = useWaves(), tempo = useTempo()
  const zoom = useStore(view, s => s.zoom), open = useStore(view, s => s.open)
  const root = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null), files = useRef<HTMLInputElement>(null)

  const before = useRef<{ rows: Row[]; parts: Record<string, Part[]> }>({ rows: [], parts: {} })
  const rows = useMemo(() => (before.current.rows = share(before.current.rows, rowsOf(project, (at, kind) => open[at] ?? kind === 'group'))), [project, open])
  const parts = useMemo(() => (before.current.parts = share(before.current.parts, Object.fromEntries(rows.map(r => [r.at, partsOf(r, project, tempo, lasts)])))), [rows, project.patterns, project.length_seconds, tempo, waves])
  Object.assign(table, { rows, parts: new Map(Object.entries(parts)), tempo })

  const width = Math.ceil(project.length_seconds * zoom)

  // What is drawn moves on in steps, somewhat ahead of the scrolling.
  const look = () => {
    const el = scroll.current!, step = Math.max(200, el.clientWidth / 2), from = Math.max(0, (Math.floor(el.scrollLeft / step) - 1) * step)
    view.set({ from, to: from + 4 * step })
  }
  useLayoutEffect(() => {
    table.scroll = scroll.current
    const el = scroll.current!, watch = new ResizeObserver(look)
    watch.observe(el)
    view.set({ zoom: (el.clientWidth - head - 40) / studio.state.project!.length_seconds })
    // A pinch, or the wheel with Command, zooms around the mouse. A plain wheel scrolls.
    let by = 1, x = 0, due = 0  // a trackpad says more than one thing for each picture
    const turn = () => { due = 0; const factor = by; by = 1; zoomTo(view.state.zoom * factor, x) }
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      by *= Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey && Math.abs(e.deltaY) < 30 ? 0.012 : 0.004)); x = e.clientX
      due ||= requestAnimationFrame(turn)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => { cancelAnimationFrame(due); watch.disconnect(); el.removeEventListener('wheel', wheel); table.scroll = null }
  }, [])
  useLayoutEffect(() => {
    const a = dropAnchor()
    if (a) scroll.current!.scrollLeft = a.seconds * zoom - a.x
    look()
  }, [zoom])

  // A film of another length: whoever saw the whole of it sees the whole of it again.
  const length = useRef(project.length_seconds)
  useLayoutEffect(() => {
    const el = scroll.current!, was = length.current
    length.current = project.length_seconds
    if (was !== project.length_seconds && Math.abs(was * view.state.zoom - (el.clientWidth - head - 40)) < 40) showTime(0, project.length_seconds)
  }, [project.length_seconds])

  // Opens the groups around what was chosen elsewhere, and shows its row.
  const chosen = useStudio(s => s.selection.layer)
  useEffect(() => {
    const ways = chosen.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/')).filter(at => !(view.state.open[at] ?? table.rows.find(r => r.at === at)?.open ?? false))
    if (ways.length) view.set({ open: { ...view.state.open, ...Object.fromEntries(ways.map(at => [at, true])) } })
    requestAnimationFrame(() => {
      const el = root.current?.querySelector(`[data-row="${CSS.escape(chosen)}"]`), box = scroll.current
      if (!el || !box) return
      const r = el.getBoundingClientRect(), b = box.getBoundingClientRect()
      if (r.top < b.top + ruler) box.scrollTop -= b.top + ruler - r.top; else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom
    })
  }, [chosen])

  useKeys(root, {
    Delete: { does: 'Delete the clips', run: () => deleteParts() },
    'mod+d': { does: 'Duplicate', run: () => duplicate() },
    'mod+c': { does: 'Copy', run: copyParts }, 'mod+x': { does: 'Cut out', run: cutOut }, 'mod+v': { does: 'Paste at the playhead', run: pasteParts },
    'mod+a': { does: 'Select every clip', run: () => studio.select({ items: [...new Set(Object.values(parts).flat().map(p => p.at))] }) },
    c: { does: 'Cut the clip under the mouse', run: () => cutHere(mouse.x, pointedElement()?.closest<HTMLElement>('[data-part]')?.dataset.part) },
    r: { does: 'Loop the clips', run: () => loopParts() },
    m: { does: 'Mute the clips', run: () => (selectedParts().length ? muteParts() : false) },
    Enter: { does: 'Open the clip', run: () => { const p = selectedParts()[0]; if (!p) return false; openPart(p) } },
    Escape: { does: 'Select nothing', run: () => studio.select({ items: [], setting: null }) },
    '+': { does: 'Zoom in', run: () => zoomTo(view.state.zoom * 1.5, mouse.x) }, '=': { does: 'Zoom in', run: () => zoomTo(view.state.zoom * 1.5, mouse.x) }, '-': { does: 'Zoom out', run: () => zoomTo(view.state.zoom / 1.5, mouse.x) },
    f: { does: 'Show the whole film', run: () => showTime(0, project.length_seconds) },
    z: { does: 'Zoom to the clips', run: zoomToParts },
  })

  useDrop(scroll, {
    accepts: what => what.kind === 'pattern' || what.kind === 'effect',
    over: (what, e) => {
      const row = rowUnder(e)
      if (what.kind === 'effect') { view.set({ ghost: null }); return row ? `Move to ${title(row.layer)}` : 'Drop it on a track' }
      const pattern = project.patterns?.find(p => p.id === (what as { id: string }).id)
      if (!pattern || !fits(row, pattern.id)) { view.set({ ghost: null }); return row && pattern ? 'Not on this track' : 'Drop it on a track that plays notes' }
      const start = snapped(secondsAt(e.clientX), e.metaKey || e.ctrlKey), end = tempo.seconds(tempo.beats(start) + pattern.beats)
      view.set({ ghost: { row: row!.at, start, end, name: nameOf(pattern) } })
      return `${nameOf(pattern)}, bar ${tempo.position(tempo.beats(start))}`
    },
    leave: () => view.set({ ghost: null, line: null }),
    drop: (what, e) => {
      const row = rowUnder(e), ghost = view.state.ghost
      view.set({ ghost: null, line: null })
      if (!row) return
      if (what.kind === 'effect') {
        const ops = moveEffect(project as unknown as Obj, studio.state.catalogue!, what.at, row.at, undefined, e.altKey)
        if (ops.length) studio.edit(`Moved an effect to ${title(row.layer)}`, ops)
        return studio.select({ layer: row.at, setting: null, items: [] })
      }
      const pattern = project.patterns?.find(p => p.id === (what as { id: string }).id)
      if (!pattern || !ghost || !fits(row, pattern.id)) return
      const made = placePattern(pattern, row.at, row.layer, Math.max(0, tempo.beats(ghost.start) - tempo.beats(row.runs[0]!.zero)))
      studio.edit(made.label, made.ops)
      studio.select({ layer: row.at, setting: null, items: [`${row.at}/source/placements/${made.placement}`] })
    },
  })

  const press = (e: React.PointerEvent) => {
    const el = e.target as HTMLElement
    if (e.button === 1) return pan(e)
    if (e.button !== 0 || el.closest('button, input, [data-own]')) return
    e.preventDefault()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const at = el.closest<HTMLElement>('[data-part]')?.dataset.part, part = at ? partAt(at) : undefined, handle = el.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined
    if (part && handle) dragHandle(e, handle, part)
    else if (part) dragPart(e, part)
    else pressEmpty(e, rowUnder(e))
  }
  const twice = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement
    if (el.closest('button, input, [data-own]')) return
    const at = el.closest<HTMLElement>('[data-part]')?.dataset.part, part = at ? partAt(at) : undefined, handle = el.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined, row = rowUnder(e)
    if (part) handle && handle !== 'start' ? resetHandle(handle, part) : openPart(part)
    else if (row) makeAt(row, secondsAt(e.clientX), e.metaKey || e.ctrlKey)
  }
  const context = (e: React.MouseEvent) => {
    const part = partAt((e.target as HTMLElement).closest<HTMLElement>('[data-part]')?.dataset.part ?? '')
    e.preventDefault()
    if (!part) return
    if (!studio.state.selection.items.includes(part.at)) studio.select({ layer: part.track, setting: null, items: [part.at] })
    openMenu({ x: e.clientX, y: e.clientY }, partMenu(part, secondsAt(e.clientX)))
  }

  return (
    <div ref={root} className="timeline" onPointerMove={e => { mouse.x = e.clientX }}>
      <Overview rows={rows} parts={parts} width={width} />
      <div ref={scroll} className="scroll" onScroll={look} onPointerDown={press} onDoubleClick={twice} onContextMenu={context}
        onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
        onDrop={e => { if (!e.dataTransfer.files.length) return; e.preventDefault(); void bring([...e.dataTransfer.files], snapped(secondsAt(e.clientX), e.metaKey)); view.set({ line: null }) }}>
        <div className="film" style={{ width: head + width + 260, minWidth: '100%' }}>
          <div className="top">
            <Corner add={e => openMenu(e, addMenu(() => files.current?.click(), e), 'New track')} />
            <Ruler width={width} />
          </div>
          {rows.map((r, i) => (
            <RowAndLanes key={r.at} row={r} parts={parts[r.at] ?? nothing} inside={insideOf(r, rows, parts)} lanes={share(undefined, lanesUnder(r, rows, lanes))} last={i === rows.length - 1} width={width} />
          ))}
          <div className="beyond" style={{ left: head + width }} />
          <Playhead />
          <Marks />
        </div>
      </div>
      <input ref={files} data-recordings type="file" hidden multiple accept="audio/*" onChange={e => { const chosen = [...e.target.files ?? []]; e.target.value = ''; void bring(chosen, studio.now()) }} />
    </div>
  )
}

const mouse = { x: 0 }
function pan(e: React.PointerEvent) {
  e.preventDefault()
  const el = table.scroll!, left = el.scrollLeft, top = el.scrollTop
  document.documentElement.dataset.cursor = 'grab'
  const free = () => { delete document.documentElement.dataset.cursor }
  pull(e, { move: (dx, dy) => { el.scrollLeft = left - dx; el.scrollTop = top - dy }, end: free, cancel: free })
}

// A closed group shows what is in it. A drum pad shows the hits that are for it.
function insideOf(row: Row, rows: Row[], parts: Record<string, Part[]>): Part[] {
  if (row.layer.key !== undefined) return parts[row.at.slice(0, row.at.lastIndexOf('/'))] ?? nothing
  if (row.kind !== 'group') return nothing
  return rows.filter(r => r.at.startsWith(`${row.at}/`) && (r.kind === 'track')).flatMap(r => parts[r.at] ?? [])
}
// A lane belongs to the row of its layer, or to the nearest one that is not folded away.
const lanesUnder = (row: Row, rows: Row[], lanes: string[]) => lanes.filter(at => {
  const holders = rows.filter(r => at.startsWith(`${r.at}/`))
  return holders.reduce<Row | undefined>((a, b) => (!a || b.at.length > a.at.length ? b : a), undefined)?.at === row.at
})

const RowAndLanes = memo(function RowAndLanes({ row, parts, inside, lanes, width }: { row: Row; parts: Part[]; inside: Part[]; lanes: string[]; last: boolean; width: number }) {
  const chosen = useStudio(s => s.selection.layer === row.at), insert = useStore(view, s => (s.insert?.at === row.at ? s.insert.where : undefined))
  return (
    <>
      <div className={`row ${row.kind}${chosen ? ' chosen' : ''}${insert ? ` ${insert}` : ''}`} data-row={row.at} style={{ height: heights[row.kind], ['--c' as string]: solid(row.colour) }}>
        <RowHead row={row} />
        <RowBody row={row} parts={parts} inside={inside} />
      </div>
      {lanes.map(at => <Lane key={at} at={at} width={width} />)}
    </>
  )
}, (a, b) => a.row === b.row && a.parts === b.parts && a.width === b.width && a.lanes.join() === b.lanes.join() && a.inside.length === b.inside.length && a.inside.every((p, i) => p === b.inside[i]))

function Corner({ add }: { add: (place: Element) => void }) {
  const grid = useStore(view, s => s.grid)
  return (
    <div className="corner" data-own>
      <button className="button small" onClick={e => add(e.currentTarget)} aria-haspopup="menu"><Icon name="plus" size={12} />Track</button>
      <button className="button quiet small" title="What clips snap to. Hold ⌘ to move freely." aria-haspopup="menu"
        onClick={e => openMenu(e.currentTarget, [{ title: 'Clips snap to' }, ...grids.map(g => ({ label: g.name, checked: g.grid === grid, run: () => setGrid(g.grid) }))], 'Snap')}>Snap: {grids.find(g => g.grid === grid)?.name}</button>
      <span className="grow" />
      <button className="button quiet small" title="Show the whole film (F)" onClick={() => showTime(0, studio.state.project!.length_seconds)}>Fit</button>
    </div>
  )
}

// What a hand is doing: the line it snaps to, the rectangle that selects, and the bar of the chosen clip.
function Marks() {
  const { zoom, line, box } = useStore(view, s => s)
  return (
    <>
      {line !== null && <div className="snapline" style={{ left: head + line * zoom }} />}
      {box && <div className="marquee" style={box} />}
      <ClipBar />
    </>
  )
}

function ClipBar() {
  const items = useStudio(s => s.selection.items), project = useStudio(s => s.project), loop = useStudio(s => s.loop), { zoom, from, to } = useStore(view, s => s)
  const bar = useRef<HTMLDivElement>(null), parts = selectedParts()
  useLayoutEffect(() => {
    const el = bar.current, film = el?.parentElement
    if (!el || !film) return
    const boxes = parts.map(p => film.querySelector(`[data-part="${CSS.escape(p.at)}"]`)?.getBoundingClientRect()).filter(b => !!b), base = film.getBoundingClientRect(), seen = table.scroll!.getBoundingClientRect()
    if (!boxes.length) { el.style.visibility = 'hidden'; return }
    const top = Math.min(...boxes.map(b => b.top)), bottom = Math.max(...boxes.map(b => b.bottom)), left = Math.max(seen.left + head + 6, Math.min(...boxes.map(b => b.left)))
    const above = top - 38 > seen.top + ruler, y = above ? top - 38 : bottom + 5
    el.style.visibility = ''
    el.style.left = `${Math.max(head + 4, Math.min(left, seen.right - el.offsetWidth - 14) - base.left)}px`
    el.style.top = `${y - base.top}px`
  }, [items, project, zoom, from, to])
  if (!parts.length) return null
  const one = parts.length === 1 ? parts[0]! : undefined, looped = loop.on && loop.from === Math.min(...parts.map(p => p.start)) && loop.to === Math.max(...parts.map(p => p.end))
  return (
    <div ref={bar} className="clipbar" role="toolbar" aria-label="Chosen clips" data-own>
      {one && <button onClick={() => openPart(one)}>{one.kind === 'placement' ? 'Notes' : 'Sound'}</button>}
      <button onClick={() => loopParts()} aria-pressed={looped} title="Play it again and again (R)">Loop</button>
      <button onClick={() => duplicate()} title="Duplicate (⌘D)">Duplicate</button>
      <button onClick={() => cutAt(studio.now())} title="Cut at the playhead. C cuts at the mouse.">Cut</button>
      <button onClick={() => muteParts()} aria-pressed={parts.every(p => p.mute)}>Mute</button>
      {one && <button aria-label="More" title="More" aria-haspopup="menu" onClick={e => openMenu(e.currentTarget, partMenu(one))}>…</button>}
      <button onClick={() => deleteParts()} title="Delete (⌫)">Delete</button>
    </div>
  )
}
