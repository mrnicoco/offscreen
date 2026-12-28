import { useEffect, useRef } from 'react'
import { onFrame } from '../core/frame.ts'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import type { Marker } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import { useTempo } from '../core/useTempo.ts'
import { lines } from './draw.ts'
import { dragLoop, scrub } from './hands.ts'
import { head, ruler, secondsAt, table, view } from './view.ts'

const none: Marker[] = []

export function Ruler({ width }: { width: number }) {
  const { zoom, from, to, grid } = useStore(view, s => s), loop = useStudio(s => s.loop), markers = useStudio(s => s.project!.markers) ?? none, length = useStudio(s => s.project!.length_seconds), tempo = useTempo()
  const musical = grid !== 'frame' && grid !== 'off', scenes = markers.filter(m => m.kind !== 'cue').sort((a, b) => a.at_seconds - b.at_seconds)
  // Numbers need room, so only some of the lines carry one.
  const strong = lines(tempo, grid, zoom, from / zoom, Math.min(length, to / zoom)).filter(l => l[1]), gap = strong.length > 1 ? (strong[1]![0] - strong[0]![0]) * zoom : 99, room = musical ? 34 : 66
  const every = Math.max(1, 2 ** Math.ceil(Math.log2(room / gap))), numbered = strong.filter(([s]) => (musical ? (tempo.bar(tempo.beats(s) + 1e-6).bar - 1) / Math.max(1, Math.round(strongStep(strong, tempo))) : Math.round(s * zoom / gap)) % every === 0)
  return (
    <div className="ruler" data-own style={{ width, height: ruler }}>
      <div className="loop" title="Drag to loop a part. Double-click to loop a scene, or the whole film." role="group" aria-label="Loop"
        onPointerDown={e => { if (e.button === 0) { e.preventDefault(); dragLoop(e, (e.target as HTMLElement).dataset.loop as 'move' ?? 'new') } }}
        onDoubleClick={e => { const s = secondsAt(e.clientX), a = scenes.findLast(m => m.at_seconds <= s), b = scenes.find(m => m.at_seconds > s); studio.setLoop({ from: a?.at_seconds ?? 0, to: b?.at_seconds ?? length, on: true }) }}>
        {loop.to > loop.from && <div data-loop="move" className={loop.on ? 'range on' : 'range'} style={{ left: loop.from * zoom, width: (loop.to - loop.from) * zoom }}>
          <span data-loop="from" /><b>{(loop.to - loop.from) * zoom > 70 ? 'Loop' : ''}</b><span data-loop="to" />
        </div>}
        {loop.to <= loop.from && <span className="hint">Drag here to loop a part</span>}
      </div>
      <div className="times" onPointerDown={e => { if (e.button === 0) { e.preventDefault(); scrub(e) } }}>
        {scenes.map((m, i) => <span key={m.id} className="scene cut" style={{ left: m.at_seconds * zoom, width: ((scenes[i + 1]?.at_seconds ?? length) - m.at_seconds) * zoom }} onDoubleClick={() => studio.setLoop({ from: m.at_seconds, to: scenes[i + 1]?.at_seconds ?? length, on: true })}>{m.name || `Scene ${i + 1}`}</span>)}
        {markers.filter(m => m.kind === 'cue').map(m => <button key={m.id} className="cue" style={{ left: m.at_seconds * zoom }} title={m.name || 'Cue'} aria-label={`Go to ${m.name || 'the cue'}`} onPointerDown={e => { e.stopPropagation(); studio.seek(m.at_seconds) }} />)}
        {numbered.map(([s]) => <span key={s} className="tick" style={{ left: Math.round(s * zoom) }}>{musical ? tempo.bar(tempo.beats(s) + 1e-6).bar : tempo.code(s)}</span>)}
      </div>
    </div>
  )
}
// How many bars there are between two lines.
const strongStep = (strong: [number, boolean][], tempo: { bar(b: number): { bar: number }; beats(s: number): number }) =>
  strong.length < 2 ? 1 : tempo.bar(tempo.beats(strong[1]![0]) + 1e-6).bar - tempo.bar(tempo.beats(strong[0]![0]) + 1e-6).bar

// The playhead. While it plays, the timeline follows it page by page, unless somebody looks elsewhere.
export function Playhead() {
  const line = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let shown = NaN, follows = true, was = false, mine = 0
    const el = table.scroll!, scrolled = () => {
      if (Math.abs(el.scrollLeft - mine) < 2) return
      const x = studio.now() * view.state.zoom - el.scrollLeft
      follows = x >= 0 && x <= el.clientWidth - head
    }
    el.addEventListener('scroll', scrolled, { passive: true })
    const stop = onFrame(() => {
      const { playing } = studio.state, x = studio.now() * view.state.zoom
      if (playing && !was) follows = true
      was = playing
      if (x !== shown && line.current) { shown = x; line.current.style.transform = `translateX(${x}px)` }
      if (!playing || !follows || document.documentElement.dataset.cursor) return
      const wide = el.clientWidth - head, at = x - el.scrollLeft
      if (at > wide - 20 || at < 0) { el.scrollLeft = x - 60; mine = el.scrollLeft }
    })
    return () => { stop(); el.removeEventListener('scroll', scrolled) }
  }, [])
  return <div className="playhead" style={{ left: head }} aria-hidden="true"><div ref={line}><span /></div></div>
}
