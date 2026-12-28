import { useEffect, useLayoutEffect, useRef } from 'react'
import { solid } from '../core/colour.ts'
import { onFrame } from '../core/frame.ts'
import { pull } from '../core/drag.ts'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import type { Part, Row } from './rows.ts'
import { head, showTime, table, view } from './view.ts'

// The whole film in one strip. Drag its frame to move, the edges of the frame to zoom, or click anywhere to go there.
export function Overview({ rows, parts, width }: { rows: Row[]; parts: Record<string, Part[]>; width: number }) {
  const strip = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), frame = useRef<HTMLDivElement>(null), line = useRef<HTMLDivElement>(null)
  const length = useStudio(s => s.project!.length_seconds), to = useStore(view, s => s.to)
  useLayoutEffect(() => {
    const el = canvas.current!, w = strip.current!.clientWidth, h = 34, sharp = Math.min(2, devicePixelRatio || 1), c = el.getContext('2d')!
    el.width = w * sharp; el.height = h * sharp
    c.scale(sharp, sharp)
    const tracks = rows.filter(r => r.kind === 'track'), row = Math.min(6, (h - 4) / Math.max(1, tracks.length))
    tracks.forEach((r, i) => {
      c.fillStyle = solid(r.colour)
      for (const p of parts[r.at] ?? []) { c.globalAlpha = p.mute ? 0.25 : 0.8; c.fillRect(p.start / length * w, 2 + i * row, Math.max(1, (p.end - p.start) / length * w - 0.5), Math.max(1, row - 1)) }
    })
  }, [rows, parts, length, to])
  useEffect(() => {
    let old = ''
    return onFrame(() => {
      const el = table.scroll, w = strip.current?.clientWidth
      if (!el || !w || !frame.current) return
      const zoom = view.state.zoom, all = length * zoom, a = Math.min(1, el.scrollLeft / all), b = Math.min(1, (el.scrollLeft + el.clientWidth - head) / all), x = studio.now() / length * w, now = `${a} ${b} ${x} ${w}`
      if (now === old) return
      old = now
      frame.current.style.left = `${a * w}px`; frame.current.style.width = `${Math.max(12, (b - a) * w)}px`
      line.current!.style.transform = `translateX(${x}px)`
    })
  }, [length, width])
  const press = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const r = strip.current!.getBoundingClientRect(), at = (x: number) => Math.min(length, Math.max(0, (x - r.left) / r.width * length)), el = table.scroll!, { zoom } = view.state
    const edge = (e.target as HTMLElement).dataset.edge, held = !!(e.target as Element).closest('.frame'), from = el.scrollLeft / zoom, end = from + (el.clientWidth - head) / zoom
    const go = (x: number) => { el.scrollLeft = at(x) * zoom - (el.clientWidth - head) / 2 }
    if (!held) { go(e.clientX); studio.seek(table.tempo.frame(at(e.clientX))) }
    const left = el.scrollLeft
    pull(e, {
      move(dx, _dy, event) {
        if (edge === 'a') showTime(Math.min(at(event.clientX), end - 0.1), end)
        else if (edge === 'b') showTime(from, Math.max(at(event.clientX), from + 0.1))
        else el.scrollLeft = left + dx / r.width * length * zoom
      },
      end(moved, event) { if (held && !moved) studio.seek(table.tempo.frame(at(event.clientX))) },
    })
  }
  return (
    <div className="whole" onPointerDown={press} onDoubleClick={() => showTime(0, length)} title="The whole film. Drag the frame to move, or its edges to zoom. Double-click for everything.">
      <div className="map" ref={strip}>
        <canvas ref={canvas} aria-hidden="true" />
        <div ref={frame} className="frame"><i data-edge="a" /><i data-edge="b" /></div>
        <div ref={line} className="now" />
      </div>
    </div>
  )
}
