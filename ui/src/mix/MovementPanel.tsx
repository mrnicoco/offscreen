// The place of the chosen sound over time, as three lines.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onFrame } from '../core/frame.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { useTempo } from '../core/useTempo.ts'
import { startOf } from '../sound/clock.ts'
import { CurveLane, CurveTools } from '../sound/CurveLane.tsx'
import { allSounds } from './mix.ts'
import { names, soundOf, wayOf } from './place.ts'
import './mix.css'

const lanes = [[names.az, 'Direction', 'left up, right down'], [names.el, 'Height', 'above, below'], [names.d, 'Distance', 'far, near']] as const

export function MovementPanel() {
  const project = useStudio(s => s.project)!, layer = useStudio(s => s.selection.layer), setting = useStudio(s => s.selection.setting), tempo = useTempo()
  const box = useRef<HTMLDivElement>(null), line = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: 0, h: 0 })
  const sound = soundOf(allSounds(), layer), length = project.length_seconds, way = sound && wayOf(sound.layer)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const look = () => setSize({ w: el.clientWidth, h: el.clientHeight }), watch = new ResizeObserver(look)
    watch.observe(el); look()
    return () => watch.disconnect()
  }, [!sound])
  useEffect(() => onFrame(() => { if (line.current) line.current.style.transform = `translateX(${studio.now() / length * size.w}px)` }), [length, size])
  if (!sound) return <p className="empty">Choose a sound to see its movement over time.</p>
  const tools = lanes.some(([n]) => setting === `${sound.at}/${n}`) ? setting! : `${sound.at}/${names.az}`, high = Math.max(40, (size.h - 8) / 3)
  return <div className="sound">
    <div className="head"><h2 className="cut">{sound.name}</h2><span className="soft">{lanes.find(([n]) => tools.endsWith(n))![1]}</span><CurveTools at={tools} /><span className="grow" /><span className="soft cut">{way === 'turn' ? 'A turn moves it. These lines are added to it.' : way === 'film' ? 'The film moves it. These lines are added to it.' : 'Click to add a point, double-click to remove it'}</span></div>
    <div className="movement">
      <div className="titles">{lanes.map(([n, name, sides]) => <button key={n} style={{ height: high }} aria-pressed={tools === `${sound.at}/${n}`} onClick={() => studio.select({ setting: `${sound.at}/${n}` })}><b>{name}</b><span className="soft">{sides}</span></button>)}</div>
      <div ref={box} className="lines">
        {size.w > 0 && lanes.map(([n]) => <CurveLane key={`${sound.at}/${n}`} at={`${sound.at}/${n}`} start={startOf(project, sound.at, 0)} pixelsPerSecond={size.w / length} height={high} snap={(t: number) => tempo.frame(t)} />)}
        <div ref={line} className="now" />
      </div>
    </div>
  </div>
}
