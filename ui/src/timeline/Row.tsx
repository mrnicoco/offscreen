import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { openMenu } from '../controls/menu.tsx'
import { Meter } from '../controls/Meter.tsx'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { useTempo } from '../core/useTempo.ts'
import { uses } from '../notes/patterns.ts'
import { automationMenu, rowMenu, toggle } from './actions.ts'
import { drawRow } from './draw.ts'
import { dragRow, rename } from './hands.ts'
import { layerAt, type Part, type Row, title } from './rows.ts'
import { heights, table, view } from './view.ts'
import { waveOf } from './waves.ts'

const nothing: Part[] = []

// Whether something moves by itself in the settings of a layer. What its inner layers do is shown on their own rows.
const automated = new WeakMap<object, boolean>()
function isAutomated(layer: object): boolean {
  if (!automated.has(layer)) {
    const look = (x: unknown): boolean => typeof x === 'object' && x !== null && (Array.isArray(x) ? x.some(look) : (Array.isArray((x as { curve?: unknown }).curve) && (x as { curve: unknown[] }).curve.length > 0) || Object.entries(x).some(([k, v]) => k !== 'children' && look(v)))
    automated.set(layer, look(layer))
  }
  return automated.get(layer)!
}

export const RowHead = memo(function RowHead({ row }: { row: Row }) {
  const { layer, at, kind } = row, name = title(layer), renaming = useStore(view, s => s.renaming === at)
  const select = () => studio.select({ layer: at, setting: null, items: [] })
  return (
    <div className="head" data-own style={{ paddingLeft: 6 + row.depth * 12 + (row.folds ? 0 : 20) }}
      onPointerDown={e => { if (e.button === 0 && !(e.target as Element).closest('button, input')) { e.preventDefault(); dragRow(e, row, select) } }}
      onDoubleClick={e => { if (!(e.target as Element).closest('button, input')) view.set({ renaming: at }) }}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); select(); openMenu({ x: e.clientX, y: e.clientY }, rowMenu(row, e.currentTarget)) }}>
      <span className="stripe" />
      {row.folds && <button className="fold" aria-expanded={row.open} aria-label={`Show what is inside ${name}`} onClick={() => view.set({ open: { ...view.state.open, [at]: !row.open } })}><Icon name="open" size={11} /></button>}
      {renaming
        ? <input className="field grow" autoFocus defaultValue={name} aria-label="New name" onFocus={e => e.currentTarget.select()} onBlur={e => { if (view.state.renaming === at) { view.set({ renaming: null }); if (e.currentTarget.value !== name) rename(at, e.currentTarget.value) } }}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') view.set({ renaming: null }) }} />
        : <span className="name cut grow" title={`${name}. Click to open it, drag to move it, double-click to rename it.`}>{name}</span>}
      <button className={isAutomated(layer) ? 'mini moves' : 'mini'} title="Automation" aria-label={`Automation of ${name}`} aria-haspopup="menu" onClick={e => openMenu(e.currentTarget, automationMenu(row, e.currentTarget))}>A</button>
      <button className="mini" aria-pressed={!!layer.mute} title="Mute" aria-label={`Mute ${name}`} onClick={() => toggle(row, 'mute')}>M</button>
      <button className="mini solo" aria-pressed={!!layer.solo} title="Hear this alone" aria-label={`Solo ${name}`} onClick={() => toggle(row, 'solo')}>S</button>
      <Meter at={at} style={{ width: 4, height: heights[kind] - 10 }} />
    </div>
  )
})

// Rows far above or below what is shown draw nothing.
function useNear(element: React.RefObject<Element | null>): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const watch = new IntersectionObserver(seen => setNear(seen.at(-1)!.isIntersecting), { root: table.scroll, rootMargin: '300px 100000px' })
    watch.observe(element.current!)
    return () => watch.disconnect()
  }, [element])
  return near
}

export const RowBody = memo(function RowBody({ row, parts: all, inside }: { row: Row; parts: Part[]; inside: Part[] }) {
  const box = useRef<HTMLDivElement>(null), near = useNear(box), parts = near ? all : nothing
  const zoom = useStore(view, s => (near ? s.zoom : 1)), from = useStore(view, s => (near ? s.from : 0)), to = useStore(view, s => (near ? s.to : 0)), grid = useStore(view, s => s.grid), tempo = useTempo(), canvas = useRef<HTMLCanvasElement>(null)
  const items = useStudio(s => s.selection.items), length = useStudio(s => s.project!.length_seconds)
  const ghost = useStore(view, s => (s.ghost?.row === row.at ? s.ghost : null)), height = heights[row.kind]
  const pad = row.layer.key !== undefined, end = Math.min(to, Math.ceil(length * zoom)), wave = parts.some(p => !p.pattern) ? waveOf(row.at, row.layer) : undefined
  // Only what matters to this row draws it again.
  const chosen = parts.filter(p => items.includes(p.at)).map(p => p.at).join()
  useLayoutEffect(() => {
    if (near && canvas.current && end > from) drawRow(canvas.current, row, pad ? inside : parts, inside, wave, { zoom, from, to: end, height, tempo, grid, selected: new Set(chosen ? chosen.split(',') : []) })
  }, [near, row, parts, inside, wave, zoom, from, end, height, tempo, grid, chosen, pad])
  return (
    <div ref={box} className="body">
      <canvas ref={canvas} aria-hidden="true" style={{ left: from, width: Math.max(0, end - from), height }} />
      {!pad && parts.map((p, i) => (p.end * zoom < from || p.start * zoom > to || p.absent ? null : <PartBox key={`${p.at} ${i}`} part={p} zoom={zoom} chosen={items.includes(p.at)} />))}
      {ghost && <div className="ghost" style={{ left: ghost.start * zoom, width: (ghost.end - ghost.start) * zoom }}>{ghost.name}</div>}
    </div>
  )
})

const PartBox = memo(function PartBox({ part: p, zoom, chosen }: { part: Part; zoom: number; chosen: boolean }) {
  const width = Math.max(3, (p.end - p.start) * zoom - 1), roomy = width > 64
  const shapes = useStudio(s => p.kind !== 'placement' || layerAt(s.project!, p.track)?.source?.type !== 'plugin')  // a recorded pattern has no level or fades of its own
  const times = useStudio(s => (p.pattern ? uses(s.project!, p.pattern.id).length : 1))
  return (
    <div className={`clip${chosen ? ' chosen' : ''}${roomy ? ' roomy' : ''}`} data-part={p.at} style={{ left: p.start * zoom, width }} role="button" aria-pressed={chosen} aria-label={p.name || 'Layer'} title={p.name}>
      <span className="name cut">{width > 26 && p.name}{times > 1 && width > 70 && <b title="This pattern is used in several places, and an edit changes all of them">{times}×</b>}{p.gain !== 0 && width > 90 && <i>{p.gain > 0 ? '+' : '−'}{Math.abs(p.gain).toFixed(1)} dB</i>}</span>
      {width > 16 && <><span className="edge start" data-handle="start" title="Drag to trim" /><span className="edge end" data-handle="end" title={p.kind === 'placement' ? 'Drag to repeat or to trim' : 'Drag to trim'} /></>}
      {roomy && shapes && p.name !== '' && <>
        <span className="dot in" data-handle="in" title="Fade in" style={{ left: Math.min(width - 14, p.fadeIn * zoom + 7) }} />
        <span className="dot out" data-handle="out" title="Fade out" style={{ right: Math.min(width - 14, p.fadeOut * zoom + 7) }} />
        {width > 110 && <span className="gain" data-handle="gain" title={`Level ${p.gain.toFixed(1)} dB. Drag up or down.`} />}
      </>}
    </div>
  )
})
