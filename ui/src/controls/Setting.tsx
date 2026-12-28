// The control of one setting of the project, found by its address: a knob, a fader, or a number.
//
// Drag it, turn the wheel on it, use the arrows, or click its number and type. Double-click for the first value.
// Shift goes slower. Modulators can be dropped on it, and "A" opens its automation on the timeline.
import { useEffect, useRef, useState } from 'react'
import { pull } from '../core/drag.ts'
import { onFrame } from '../core/frame.ts'
import { studio } from '../core/studio.ts'
import { useDrop } from '../core/useDrop.ts'
import { useStudio } from '../core/useStudio.ts'
import { startOf } from '../sound/clock.ts'
import { addMovement, listenTargets, type Movement } from '../sound/edits.ts'
import type { Found } from '../sound/address.ts'
import type { Obj, Op, Spec } from '../sound/types.ts'
import { baseOf, isMoved, mover, reach } from '../sound/evaluate.ts'
import { layerName } from '../sound/address.ts'
import { openMenu } from './menu.tsx'
import { format, parse, toKnob, wrap } from './scale.ts'
import { nudge, reset, settle, setTo, turn } from './turn.ts'
import { useFound } from './useFound.ts'

export type Look = 'knob' | 'fader' | 'value'
type Props = { at: string; look?: Look; label?: string }

export function Setting({ at, look = 'knob', label }: Props) {
  const found = useFound(at), ready = useStudio(s => !!s.catalogue)
  if (!found?.spec || !ready) return null
  return <Control key={at} found={found} look={look} label={label ?? found.name} />
}

const arc = (from: number, to: number, r: number) => {
  const at = (x: number) => { const a = (-225 + 270 * x) * Math.PI / 180; return `${(21 + r * Math.cos(a)).toFixed(2)} ${(21 + r * Math.sin(a)).toFixed(2)}` }
  return to - from < 1e-4 ? '' : `M${at(from)}A${r} ${r} 0 ${to - from > 2 / 3 ? 1 : 0} 1 ${at(to)}`
}
const marks = Array.from({ length: 11 }, (_, i) => i / 10)  // the scale of the mark of Offscreen
const angle = (spec: Spec, x: number) => (spec.round ? 180 - 360 * x : -135 + 270 * x)  // a direction turns like the thing itself: to the left is to the left
const percent = (x: number) => `${(100 * x).toFixed(2)}%`

function Control({ found, look, label }: { found: Found; look: Look; label: string }) {
  const spec = found.spec!, value = baseOf(found.value, spec), position = toKnob(spec, value), moved = isMoved(found.value)
  const box = useRef<HTMLDivElement>(null), slider = useRef<HTMLDivElement>(null), live = useRef<SVGCircleElement & HTMLSpanElement>(null)
  const [typing, setTyping] = useState(false)
  const selected = useStudio(s => s.selection.setting === found.at)
  const project = useStudio(s => (moved ? s.project : null)), catalogue = useStudio(s => s.catalogue)!
  const full = found.trail.slice(-3).map(s => s.name).join(', ')
  const latest = useRef(found)
  latest.current = found

  useDrop(box, {
    accepts: what => what.kind === 'modulator' || what.kind === 'signal',
    over: () => `Move ${label}`,
    drop: (what, e) => {
      const add = (type: Movement, own: Obj, options: { track?: string; signal?: string } = {}, first: Op[] = []) => {
        const { ops, at } = addMovement(found, type, options)
        for (const op of ops) if (op.op === 'add') Object.assign(op.item as Obj, own)
        studio.edit(`Move ${full}`, [...first, ...ops])
        studio.select({ layer: found.layer, setting: at.slice(0, at.lastIndexOf('/')) })
      }
      if (what.kind === 'signal') {
        // A thing that crosses the picture takes its sound with it, from one side to the other.
        if (found.at.endsWith('/pan') && what.id.endsWith('-x')) return add('signal', { depth: 1.4 }, { signal: what.id }, [{ op: 'set', at: found.at, value: -0.7 }])
        return add('signal', {}, { signal: what.id })
      }
      if (what.kind !== 'modulator') return
      const own = what.settings as Obj
      if (what.type !== 'follow' || own.track) return add(what.type as Movement, own)
      openMenu({ x: e.clientX, y: e.clientY }, [
        { title: 'Follow the level of' },
        ...listenTargets(studio.state.project as unknown as Obj, found.layer).map(r => ({ label: layerName(r.layer), run: () => add('follow', own, { track: r.at }) })),
      ])
    },
  })

  // The wheel must not scroll the panel at the same time, which only a listener of our own can promise.
  useEffect(() => {
    const wheel = (e: WheelEvent) => { e.preventDefault(); nudge(latest.current, -Math.sign(e.deltaY) * Math.min(0.03, Math.abs(e.deltaY) / 2500) * (e.shiftKey ? 0.2 : 1)) }
    const el = slider.current!
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  // The dot shows where the setting is at the moment that is heard.
  useEffect(() => {
    if (!project) return
    const at = mover(found.value, spec, { catalogue })
    let shown = NaN
    return onFrame(() => {
      const now = studio.now(), v = at(now - startOf(project, found.at, now)), x = toKnob(spec, spec.round ? wrap(v) : v)
      if (Math.abs(x - shown) < 0.001 || !live.current) return
      shown = x
      if (look === 'knob') live.current.setAttribute('transform', `rotate(${angle(spec, x)} 21 21)`)
      else live.current.style.bottom = percent(x)
    })
  }, [project, found, spec, catalogue, look])

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    settle()
    e.preventDefault()
    slider.current?.focus({ preventScroll: true })
    const t = turn(latest.current), length = look === 'fader' ? slider.current!.clientHeight : 180
    let last = 0
    document.documentElement.dataset.cursor = 'ns'
    const free = () => { delete document.documentElement.dataset.cursor }
    pull(e, {
      move(_dx, dy, event) { t.by((last - dy) / length * (event.shiftKey ? 0.1 : 1)); last = dy },
      end(didMove) { free(); if (didMove) t.end(); studio.select({ layer: found.layer, setting: found.at }) },
      cancel() { free(); t.cancel() },
    })
  }
  const keys = (e: React.KeyboardEvent) => {
    const step = { ArrowUp: 0.01, ArrowRight: 0.01, ArrowDown: -0.01, ArrowLeft: -0.01, PageUp: 0.1, PageDown: -0.1 }[e.key]
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (step) nudge(latest.current, step * (e.shiftKey ? 0.2 : 1))
    else if (e.key === 'Enter' || /^[-0-9.,]$/.test(e.key)) setTyping(true)
    else return
    e.preventDefault()
  }

  const handle = {
    ref: slider, role: 'slider', tabIndex: 0, 'aria-label': full, 'aria-valuemin': spec.low, 'aria-valuemax': spec.high, 'aria-valuenow': value, 'aria-valuetext': format(spec, value),
    onPointerDown: down, onDoubleClick: () => reset(latest.current), onKeyDown: keys, title: full,
  }
  const number = typing
    ? <Typed start={format(spec, value)} label={full} done={text => {
      setTyping(false)
      slider.current?.focus({ preventScroll: true })
      const v = text === undefined ? undefined : parse(spec, text)
      if (v !== undefined && v !== value) setTo(latest.current, v)
    }} />
    : <button className={moved ? 'number cut moves' : 'number cut'} tabIndex={-1} title="Click to type a value" onClick={() => setTyping(true)}>{format(spec, value)}</button>
  const automate = <button className="automate" tabIndex={-1} aria-label={`Automate ${label}`} title="Automate it on the timeline" onClick={() => studio.automate(found.at)}>A</button>
  const [low, high] = moved ? reach(found.value, spec, catalogue).map(v => toKnob(spec, v)) as [number, number] : [0, 0]
  const middle = spec.low < 0 && spec.unit !== 'dB' || spec.depth ? toKnob(spec, 0) : 0  // what goes both ways starts in the middle

  if (look === 'fader') return (
    <div ref={box} className={`fader${selected ? ' selected' : ''}${moved ? ' moves' : ''}`}>
      <div className="slot" {...handle}>
        <span className="fill" style={{ height: percent(position) }} />
        {moved && <span className="reach" style={{ bottom: percent(low), height: percent(high - low) }} />}
        <span className="cap" style={{ bottom: percent(position) }} />
        {moved && <span ref={live} className="live" />}
      </div>
      {automate}{number}
    </div>
  )
  if (look === 'value') return (
    <div ref={box} className={selected ? 'value selected' : 'value'}>
      <div className="name" {...handle}>{label}</div>{number}{automate}
    </div>
  )
  return (
    <div ref={box} className={`knob${selected ? ' selected' : ''}${moved ? ' moves' : ''}`}>
      <span className="name cut">{label}</span>
      <div className="dial" {...handle}>
        <svg viewBox="0 0 42 42" aria-hidden="true">
          {moved && !spec.round && <path className="reach" d={arc(low, high, 18)} />}
          <g className="marks">{marks.map(m => <path key={m} className={spec.round || (m >= Math.min(middle, position) - 0.02 && m <= Math.max(middle, position) + 0.02) ? 'on' : ''} d="M21 4.8V1.2" transform={`rotate(${angle(spec, m)} 21 21)`} />)}</g>
          <circle className="hub" cx="21" cy="21" r="8" />
          <circle className="ring" cx="21" cy="21" r="10.5" />
          <path className="notch" d="M21 15V6" transform={`rotate(${angle(spec, position)} 21 21)`} />
          {moved && <circle ref={live} className="live" cx="21" cy="3" r="3" />}
        </svg>
      </div>
      {automate}{number}
    </div>
  )
}

// A number that is being typed. Enter or a click elsewhere keeps it, Escape does not.
export function Typed({ start, label, done }: { start: string; label: string; done: (text?: string) => void }) {
  const over = useRef(false)
  const finish = (text?: string) => { if (!over.current) { over.current = true; done(text) } }
  return <input className="typed" autoFocus defaultValue={start} aria-label={label} onFocus={e => e.currentTarget.select()} onBlur={e => finish(e.currentTarget.value)}
    onPointerDown={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Enter') finish(e.currentTarget.value); if (e.key === 'Escape') finish(); e.stopPropagation() }} />
}
