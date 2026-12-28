// The picture of an effect on its card: what it does to the sound now, with handles to change it.
import { type PointerEvent, useEffect, useRef } from 'react'
import { fromKnob, tidy, toKnob } from '../controls/scale.ts'
import { pull } from '../core/drag.ts'
import { onFrame } from '../core/frame.ts'
import { studio } from '../core/studio.ts'
import type { Found } from './address.ts'
import { addBand } from './edits.ts'
import { baseOf } from './evaluate.ts'
import { readingOf, valueNow } from './live.ts'
import { bandDb, compressed, filterDb, hzToX, saturated, xToHz } from './responses.ts'
import { idOf, objects, type Obj, type Op } from './types.ts'
import { wordsOf } from './words.ts'

export const hasGraph = (type: string) => ['lowpass', 'highpass', 'bandpass', 'equaliser', 'compressor', 'limiter', 'saturator'].includes(type)

type Handle = { x: number; y: number; at: string; across: string; up?: string }  // the settings that it moves sideways and upwards
type Frame = { width: number; height: number; handles: Handle[] }

const span = { equaliser: 24, filter: 36, level: 60 }
const isFilter = (type: string) => type.endsWith('pass')
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x))

// Colours come from the page, so the graph follows its look.
function ink(canvas: HTMLElement) {
  const css = getComputedStyle(canvas), of = (name: string, other: string) => css.getPropertyValue(name).trim() || other
  return { line: css.color, faint: of('--edge', '#d3d7db'), soft: of('--soft', '#54575c'), moved: of('--move-line', '#a87c00'), chosen: of('--move', '#ffd400'), sound: of('--sound', '#d9512c'), paper: of('--field', '#fff'), font: css.fontFamily }
}
type Ink = ReturnType<typeof ink>

function paint(c: CanvasRenderingContext2D, found: Found, width: number, height: number, k: Ink): Handle[] {
  const effect = found.value as Obj, type = String(effect.type), v = (name: string) => valueNow(`${found.at}/${name}`), moved = (name: string) => !!readingOf(`${found.at}/${name}`)?.moved
  const handles: Handle[] = []
  const line = (points: (x: number) => number, colour = k.line, wide = 2.5) => {
    c.strokeStyle = colour; c.lineWidth = wide; c.beginPath()
    for (let x = 0; x <= width; x += 2) c.lineTo(x, points(x))
    c.stroke()
  }
  const rule = (x0: number, y0: number, x1: number, y1: number, colour = k.faint) => { c.strokeStyle = colour; c.lineWidth = 1; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke() }
  const put = (h: Handle, hot: boolean) => {
    handles.push(h)
    c.beginPath(); c.arc(h.x, h.y, 5.5, 0, 7); c.fillStyle = hot ? k.chosen : k.paper; c.fill(); c.strokeStyle = k.line; c.lineWidth = 2.5; c.stroke()
  }

  if (type === 'equaliser' || isFilter(type)) {
    const reach = type === 'equaliser' ? span.equaliser : span.filter, toY = (db: number) => height / 2 - db / reach * height / 2
    c.font = `11px ${k.font}`; c.fillStyle = k.soft
    for (const hz of [100, 1000, 10000]) { const x = Math.round(hzToX(hz) * width) + 0.5; rule(x, 0, x, height); c.fillText(hz < 1000 ? '100' : `${hz / 1000}k`, x + 3, height - 4) }
    rule(0, toY(0), width, toY(0))
    if (type === 'equaliser') {
      const bands = objects(effect.bands).map(b => {
        const at = `${found.at}/${idOf(b)}`
        return { at, moved: ['hz', 'gain_db', 'q'].some(n => readingOf(`${at}/${n}`)?.moved), shape: String(b.shape ?? 'bell'), hz: valueNow(`${at}/hz`), gain_db: valueNow(`${at}/gain_db`), q: valueNow(`${at}/q`) }
      })
      line(x => toY(clamp(bands.reduce((sum, b) => sum + bandDb(b, xToHz(x / width)), 0), -reach, reach)))
      for (const b of bands) put({ at: b.at, x: hzToX(b.hz) * width, y: toY(clamp(b.gain_db, -reach * 0.94, reach * 0.94)), across: 'hz', up: 'gain_db' }, b.moved)
    } else {
      const cutoff = v('cutoff_hz'), resonance = v('resonance'), slope = Number(effect.slope ?? 12)
      line(x => toY(clamp(filterDb(type, xToHz(x / width), cutoff, resonance, slope), -reach * 1.1, reach)))
      put({ at: found.at, x: hzToX(cutoff) * width, y: toY(clamp(filterDb(type, cutoff, cutoff, resonance, slope), -reach * 0.9, reach * 0.9)), across: 'cutoff_hz', up: 'resonance' }, moved('cutoff_hz') || moved('resonance'))
    }
  } else if (type === 'compressor' || type === 'limiter') {
    const toX = (db: number) => (db / span.level + 1) * width, toY = (db: number) => -db / span.level * height
    for (let db = -48; db < 0; db += 12) { rule(toX(db), 0, toX(db), height); rule(0, toY(db), width, toY(db)) }
    c.setLineDash([3, 4]); rule(0, height, width, 0, k.soft); c.setLineDash([])
    const threshold = type === 'limiter' ? v('ceiling_db') - v('input_db') : v('threshold_db')
    const out = type === 'limiter' ? (db: number) => Math.min(db + v('input_db'), v('ceiling_db')) : (() => {
      const ratio = v('ratio'), knee = v('knee_db'), makeup = v('makeup_db')
      return (db: number) => compressed(db, threshold, ratio, knee, makeup)
    })()
    const name = type === 'limiter' ? 'input_db' : 'threshold_db'
    rule(toX(threshold), 0, toX(threshold), height, moved(name) ? k.moved : k.soft)
    line(x => toY(out((x / width - 1) * span.level)))
    if (type === 'compressor') put({ at: found.at, x: clamp(toX(threshold), 6, width - 6), y: clamp(toY(out(threshold)), 6, height - 6), across: 'threshold_db', up: 'ratio' }, moved('threshold_db') || moved('ratio'))
    else put({ at: found.at, x: width - 8, y: clamp(toY(v('ceiling_db')), 6, height - 6), across: '', up: 'ceiling_db' }, moved('ceiling_db'))
    const held = Math.abs(studio.reduction(found.at))  // how much it holds back now, from the right
    if (held >= 0.1) {
      const wide = Math.min(1, held / 24) * width
      c.fillStyle = k.sound; c.fillRect(width - wide, 0, wide, 5)
      c.font = `11px ${k.font}`; c.fillStyle = k.soft; c.fillText(`−${held.toFixed(1)} dB`, 6, 16)
    }
  } else if (type === 'saturator') {
    rule(width / 2, 0, width / 2, height); rule(0, height / 2, width, height / 2)
    const drive = v('drive_db'), output = v('output_db'), top = Math.max(1, 10 ** (output / 20)) * 1.08
    line(x => height / 2 - saturated(x / width * 2 - 1, drive, output) / top * height / 2, moved('drive_db') ? k.moved : k.line)
  }
  return handles
}

export function EffectGraph({ found, width = 200, height = 160 }: { found: Found; width?: number; height?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null), frame = useRef<Frame>({ width, height, handles: [] }), latest = useRef(found)
  latest.current = found
  const effect = found.value as Obj, type = String(effect.type)

  useEffect(() => {
    let drawn: unknown, at = -1, colours: Ink | undefined, ratio = 0
    return onFrame(() => {
      const e = canvas.current
      if (!e) return
      const now = studio.now(), still = drawn === latest.current.value && now === at && ratio === devicePixelRatio
      if (still) return
      if (drawn !== latest.current.value || !colours) colours = ink(e)
      drawn = latest.current.value; at = now; ratio = devicePixelRatio
      if (e.width !== Math.round(width * ratio)) e.width = Math.round(width * ratio), e.height = Math.round(height * ratio)
      const c = e.getContext('2d')!
      c.setTransform(ratio, 0, 0, ratio, 0, 0); c.clearRect(0, 0, width, height)
      frame.current = { width, height, handles: paint(c, latest.current, width, height, colours) }
    })
  }, [width, height])

  const spot = (e: { clientX: number; clientY: number }) => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  const nearest = (e: { clientX: number; clientY: number }) => {
    const p = spot(e), all = frame.current.handles.map(h => ({ h, away: Math.hypot(h.x - p.x, h.y - p.y) })).sort((a, b) => a.away - b.away)
    return all[0] && (type !== 'equaliser' || all[0].away < 40) ? all[0].h : undefined
  }
  const down = (e: PointerEvent) => {
    if (e.button) return
    const h: Handle | undefined = type === 'saturator' ? { x: 0, y: 0, at: found.at, across: '', up: 'drive_db' } : nearest(e)
    if (!h) return
    // The handle shows where the setting is now, and the drag changes the value under its movement.
    const setting = (name: string | undefined) => {
      const r = name ? readingOf(`${h.at}/${name}`) : undefined
      return r && { at: `${h.at}/${name}`, spec: r.spec!, from: toKnob(r.spec!, baseOf(r.value, r.spec!)), value: baseOf(r.value, r.spec!) }
    }
    const across = setting(h.across), up = setting(h.up), gesture = studio.gesture()
    studio.select({ setting: (up ?? across)!.at })
    pull(e, {
      move: (dx, dy, e) => {
        const fine = e.shiftKey ? 0.2 : 1, ops: Op[] = []
        if (across) {
          const value = across.spec.unit === 'Hz' ? xToHz(hzToX(across.value) + dx * fine / width) : across.value + dx * fine / width * span.level
          ops.push({ op: 'set', at: across.at, value: tidy(clamp(value, across.spec.low, across.spec.high)) })
        }
        if (up) {
          const value = up.spec.unit === 'dB' && h.up !== 'drive_db' ? up.value - dy * fine / height * (type === 'equaliser' ? 2 * span.equaliser : span.level) : fromKnob(up.spec, up.from - dy * fine / height)
          ops.push({ op: 'set', at: up.at, value: tidy(clamp(value, up.spec.low, up.spec.high)) })
        }
        gesture.update(ops)
      },
      end: moved => { if (moved) gesture.commit(`Reshaped ${wordsOf(found)}`); else gesture.cancel() },
      cancel: () => gesture.cancel(),
    })
  }
  const add = (e: { clientX: number; clientY: number }) => {
    if (type !== 'equaliser' || nearest(e)) return
    const p = spot(e), band = addBand(found, xToHz(p.x / width), (0.5 - p.y / height) * 2 * span.equaliser)
    studio.edit(`Added a band to ${wordsOf(found)}`, band.ops)
    studio.select({ setting: `${band.at}/gain_db` })
  }
  const hint = type === 'equaliser' ? 'Drag a point, or double-click to add one' : 'Drag to change it'
  return <canvas ref={canvas} className="effect-graph" style={{ width, height }} title={hint} role="img" aria-label={`What ${wordsOf(found)} does to the sound`} onPointerDown={down} onDoubleClick={add} />
}

