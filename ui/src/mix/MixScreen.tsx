// The screen for the mix: the whole film as a strip, and the sounds around the listener. The mixer is in the panel below.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { solid } from '../core/colour.ts'
import { pull } from '../core/drag.ts'
import { onFrame } from '../core/frame.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { useTempo } from '../core/useTempo.ts'
import { partsOf, rowsOf } from '../timeline/rows.ts'
import { lasts, useWaves } from '../timeline/waves.ts'
import { View } from './View.tsx'
import './mix.css'

export function MixScreen() {
  return <div className="mix-screen"><Strip /><div className="stage"><View kind="above" /><View kind="picture" /></div></div>
}

function Strip() {
  const project = useStudio(s => s.project)!, loop = useStudio(s => s.loop), tempo = useTempo(), waves = useWaves(), length = project.length_seconds
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), line = useRef<HTMLDivElement>(null), [w, setW] = useState(0)
  const rows = useMemo(() => rowsOf(project, (_at, kind) => kind === 'group').filter(r => r.kind !== 'group').map(r => ({ colour: r.colour, parts: partsOf(r, project, tempo, lasts) })), [project, tempo, waves])
  useLayoutEffect(() => {
    const el = box.current!, look = () => setW(el.clientWidth), watch = new ResizeObserver(look)
    watch.observe(el); look()
    return () => watch.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = canvas.current!, h = 44, sharp = Math.min(2, devicePixelRatio || 1), c = el.getContext('2d')!, row = Math.min(8, (h - 6) / Math.max(1, rows.length))
    el.width = w * sharp; el.height = h * sharp
    c.scale(sharp, sharp)
    rows.forEach((r, i) => {
      c.fillStyle = solid(r.colour)
      for (const p of r.parts) { c.globalAlpha = p.mute ? 0.25 : 0.85; c.fillRect(p.start / length * w, 3 + i * row, Math.max(1, (p.end - p.start) / length * w - 0.5), Math.max(1, row - 1.5)) }
    })
  }, [rows, w, length])
  useEffect(() => onFrame(() => { if (line.current) line.current.style.transform = `translateX(${studio.now() / length * w}px)` }), [length, w])
  const go = (x: number) => { const b = box.current!.getBoundingClientRect(); studio.seek(tempo.frame(Math.min(length, Math.max(0, (x - b.left) / b.width * length)))) }
  return <div ref={box} className="film-strip" title="The whole film. Click or drag to go there." onPointerDown={e => { if (e.button) return; e.preventDefault(); go(e.clientX); pull(e, { move: (_x, _y, event) => go(event.clientX), end() {} }) }}>
    {loop.on && <span className="loop" style={{ left: `${loop.from / length * 100}%`, width: `${(loop.to - loop.from) / length * 100}%` }} />}
    <canvas ref={canvas} aria-hidden="true" /><div ref={line} className="now" />
  </div>
}
