// The sounds around the listener: from above, with their direction and distance, and around the picture, with their height.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { solid } from '../core/colour.ts'
import { pull } from '../core/drag.ts'
import { onFrame } from '../core/frame.ts'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import type { Project } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import { shown } from '../picture/Picture.tsx'
import { rowsOf } from '../timeline/rows.ts'
import { allSounds, dragOn, heardSounds, isQuiet, mix, placeAt, putTo } from './mix.ts'
import { aroundPicture, fromAbove, inPicture, labels, type PictureLay, type Place, ringOf, type Sound, type TopLay, wayOf, words } from './place.ts'

const rad = Math.PI / 180
const px = (x: number) => x.toFixed(1)

export function coloursOf(project: Project): Map<string, string> {
  return new Map(rowsOf(project, (_at, kind) => kind === 'group').map(r => [r.at, r.colour]))
}
type Puck = { g: SVGGElement; halo: SVGCircleElement; core: SVGCircleElement; left: SVGCircleElement; right: SVGCircleElement; name: SVGTextElement; wide: number; last?: number; level: number }

export function View({ kind }: { kind: 'above' | 'picture' }) {
  const box = useRef<HTMLDivElement>(null), svg = useRef<SVGSVGElement>(null), path = useRef<SVGPathElement>(null), says = useRef<HTMLSpanElement>(null), pucks = useRef(new Map<string, SVGGElement>())
  const [size, setSize] = useState({ w: 0, h: 0 })
  const project = useStudio(s => s.project)!, chosen = useStudio(s => s.selection.layer), film = project.film, loop = useStudio(s => s.loop), recording = useStore(mix, s => s.recording)
  const list = useMemo(() => heardSounds(), [project]), colours = useMemo(() => coloursOf(project), [project])
  const above = kind === 'above', ratio = (film?.width || 16) / (film?.height || 9)
  const lay = useMemo(() => (above ? fromAbove(size.w, size.h) : aroundPicture(size.w, size.h, ratio)), [above, size, ratio])
  const isChosen = (s: Sound) => s.at === chosen || chosen.startsWith(`${s.at}/`) || s.groups.includes(chosen)
  const mine = list.find(s => s.at === chosen || chosen.startsWith(`${s.at}/`))

  useLayoutEffect(() => {
    const el = box.current!, look = () => setSize({ w: el.clientWidth, h: el.clientHeight }), watch = new ResizeObserver(look)
    watch.observe(el); look()
    return () => watch.disconnect()
  }, [])

  useEffect(() => {
    if (!size.w) return
    const drawn = list.flatMap((sound): { sound: Sound; p: Puck }[] => {
      const g = pucks.current.get(sound.at)
      if (!g) return []
      const [halo, left, right, , core] = g.querySelectorAll('circle'), name = g.querySelector('text')!
      return [{ sound, p: { g, halo: halo!, left: left!, right: right!, core: core!, name, wide: name.getComputedTextLength(), level: 0 } }]
    })
    let before = '', time = 0
    return onFrame(now => {
      const places = drawn.map(({ sound }) => placeAt(sound)), key = places.map(p => `${px(p.az)} ${px(p.el)} ${p.d.toFixed(2)} ${px(p.w)}`).join()
      drawn.forEach(({ sound, p }) => {
        const level = Math.max(0, Math.min(1, (studio.peak(sound.at) + 54) / 54)), next = Math.max(level, p.level - (now - time) * 0.0012)
        if (next !== p.level) p.halo.setAttribute('r', px(next > 0.01 ? 9 + 26 * next ** 1.5 : 0))
        p.level = next
      })
      time = now
      if (key === before) return
      before = key
      const at = places.map(p => lay.to(p)), order = drawn.map((_, i) => i).sort((a, b) => Number(isChosen(drawn[b]!.sound)) - Number(isChosen(drawn[a]!.sound)))
      drawn.forEach(({ sound, p }, i) => {
        const place = places[i]!, [x, y] = at[i]!, lift = Math.min(180, place.w / 2)
        p.g.setAttribute('transform', `translate(${px(x)} ${px(y)})`)
        p.g.setAttribute('aria-label', `${sound.name}, ${words(place)}`)
        if (above) p.core.setAttribute('r', px(9 * (1 + place.el / 90 * 0.45)))
        for (const [dot, by] of [[p.left, lift], [p.right, -lift]] as const) {
          const [ax, ay] = lay.to({ ...place, az: ((place.az + by + 180) % 360 + 360) % 360 - 180 })
          dot.setAttribute('cx', px(ax - x)); dot.setAttribute('cy', px(ay - y))
        }
      })
      labels(order.map(i => ({ x: at[i]![0], y: at[i]![1], w: drawn[i]!.p.wide, last: drawn[i]!.p.last })), size.w, size.h).forEach((l, k) => {
        const { p } = drawn[order[k]!]!
        p.last = l.choice
        p.name.setAttribute('x', px(l.x)); p.name.setAttribute('y', px(l.y)); p.name.setAttribute('text-anchor', l.anchor)
      })
      const i = mine ? list.indexOf(mine) : -1, here = places[i]
      if (says.current) says.current.textContent = here && mine ? `${mine.name}: ${words(here)}. ${inPicture(here) ? 'In the picture.' : 'Off screen.'}` : ''
    })
  }, [list, lay, size, chosen])

  // The way of the chosen sound, through the loop or the whole film.
  useEffect(() => {
    const el = path.current
    if (!el) return
    const moves = mine && allSounds().some(s => (s.at === mine.at || mine.groups.includes(s.at)) && wayOf(s.layer) !== 'still')
    if (!mine || !moves || !size.w) { el.setAttribute('d', ''); return }
    const from = loop.on ? loop.from : 0, to = loop.on && loop.to > loop.from ? loop.to : project.length_seconds, n = Math.min(900, Math.max(240, Math.ceil((to - from) * 10)))
    let d = '', last: number | undefined
    for (let i = 0; i <= n; ++i) {
      const p = placeAt(mine, from + (to - from) * i / n), [x, y] = lay.to(p)
      d += `${last === undefined || (!above && Math.abs(p.az - last) > 180) ? 'M' : 'L'}${px(x)} ${px(y)}`
      last = p.az
    }
    el.setAttribute('d', d)
  }, [project, chosen, lay, size, loop])

  const choose = (sound: Sound) => { if (!chosen.startsWith(`${sound.at}/`)) studio.select({ layer: sound.at, setting: null, items: [] }) }
  const down = (e: React.PointerEvent<SVGGElement>, sound: Sound) => {
    if (e.button) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    choose(sound)
    const b = svg.current!.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top
    let hand: ReturnType<typeof dragOn> | undefined
    pull(e, {
      move: (dx, dy) => { (hand ??= dragOn(sound, lay, x, y)).to(x + dx, y + dy) },
      end: () => hand?.end(`Moved ${sound.name}`),
      cancel: () => hand?.cancel(),
    })
  }
  const keys = (e: React.KeyboardEvent, sound: Sound) => {
    const by = e.shiftKey ? 1 : 5, now = placeAt(sound), far = 2 ** (by / 20)
    const to: Partial<Place> | undefined = e.metaKey || e.ctrlKey || e.altKey ? undefined : { ArrowLeft: { az: now.az + by }, ArrowRight: { az: now.az - by }, ArrowUp: above ? { d: now.d * far } : { el: now.el + by }, ArrowDown: above ? { d: now.d / far } : { el: now.el - by } }[e.key]
    if (!to) return
    e.preventDefault(); e.stopPropagation()
    choose(sound)
    studio.edit(`Moved ${sound.name}`, putTo(sound, to))
  }
  const back = (sound: Sound) => {
    const place = studio.state.catalogue!.place!, own = (['azimuth_deg', 'elevation_deg', 'distance_m', 'width_deg'] as const).filter(n => sound.layer[n] !== undefined)
    if (own.length) studio.edit(`${sound.name} back to the front`, own.map(n => ({ op: 'set', at: `${sound.at}/${n}`, value: { value: place[n]!.initial } })))
  }

  return (
    <section className={`view${recording ? ' recording' : ''}`} aria-label={above ? 'From above' : 'Around the picture'}>
      <h2>{above ? 'From above' : 'Around the picture'}{above ? <span ref={says} className="soft cut" /> : <span className="soft cut">direction and height</span>}</h2>
      <div ref={box} className="room">
        {!above && size.w > 0 && <Film lay={lay as PictureLay} />}
        {size.w > 0 && <svg ref={svg} width={size.w} height={size.h} role="group" aria-label={above ? 'The sounds around you, seen from above' : 'The sounds around the picture'}>
          {above ? <Ground lay={lay as TopLay} /> : <Wall lay={lay as PictureLay} />}
          <path ref={path} className="way" />
          {list.map(s => <g key={s.at} ref={el => { if (el) pucks.current.set(s.at, el); else pucks.current.delete(s.at) }} className="puck" role="button" tabIndex={0} data-at={s.at} data-on={isChosen(s) || undefined} data-off={isQuiet(s) || undefined}
            style={{ '--c': solid(colours.get(s.at) ?? '') } as React.CSSProperties} onPointerDown={e => down(e, s)} onDoubleClick={() => back(s)} onKeyDown={e => keys(e, s)} onFocus={e => { if (e.currentTarget.matches(':focus-visible')) choose(s) }}>
            <circle className="halo" r="0" /><circle className="ear" r="3.5" /><circle className="ear" r="3.5" /><circle className="hit" r="22" /><circle className="core" r="9" /><text>{s.name}</text>
          </g>)}
        </svg>}
      </div>
    </section>
  )
}

function Ground({ lay: { cx, cy, r } }: { lay: TopLay }) {
  const at = (a: number, l: number) => `${px(cx - Math.sin(a * rad) * l)} ${px(cy - Math.cos(a * rad) * l)}`, front = ringOf(2) * r
  return <g className="ground" aria-hidden="true">
    <circle cx={cx} cy={cy} r={r} className="floor" />
    <path className="wedge" d={`M${cx} ${cy}L${at(30, r)}A${r} ${r} 0 0 1 ${at(-30, r)}Z`} />
    {[1, 2, 4, 8].map(d => <g key={d}><circle cx={cx} cy={cy} r={ringOf(d) * r} className="ring" data-main={d === 2 || undefined} />{d < 8 && <text x={cx + 5} y={cy + ringOf(d) * r - 4}>{d} m</text>}</g>)}
    <path className="screen" d={`M${at(30, front)}A${front} ${front} 0 0 1 ${at(-30, front)}`} />
    <text x={cx} y={cy - r + 20} textAnchor="middle">Picture</text>
    <text x={cx - r + 8} y={cy - 6}>Left</text><text x={cx + r - 8} y={cy - 6} textAnchor="end">Right</text><text x={cx} y={cy + r - 8} textAnchor="middle">Behind</text>
    <g className="head" transform={`translate(${cx} ${cy})`}><path d="M-4 -10L0 -17L4 -10Z" /><circle r="11" /><rect x="-14" y="-5" width="4" height="10" rx="2" /><rect x="10" y="-5" width="4" height="10" rx="2" /></g>
  </g>
}

function Wall({ lay: { x, y, wide } }: { lay: PictureLay }) {
  const bottom = y(-90) + 19, left = x(180), right = x(-180), roomy = right - left > 420
  return <g className="ground" aria-hidden="true">
    <path className="floor" fillRule="evenodd" d={`M${left} ${y(90)}H${right}V${y(-90)}H${left}ZM${x(30)} ${y(17)}V${y(-17)}H${x(-30)}V${y(17)}Z`} />
    {[90, -90].map(a => <line key={a} x1={x(a)} x2={x(a)} y1={y(90)} y2={y(-90)} className="ring" />)}
    <line x1={left} x2={x(30)} y1={y(0)} y2={y(0)} className="ring" /><line x1={x(-30)} x2={right} y1={y(0)} y2={y(0)} className="ring" />
    <rect x={x(30)} y={y(17)} width={wide} height={y(-17) - y(17)} rx="3" className="frame" />
    <text x={left} y={bottom}>Behind</text>{roomy && <text x={x(90)} y={bottom} textAnchor="middle">Left</text>}<text x={x(0)} y={bottom} textAnchor="middle">In front</text>{roomy && <text x={x(-90)} y={bottom} textAnchor="middle">Right</text>}<text x={right} y={bottom} textAnchor="end">Behind</text>
    <text x={left + 8} y={y(90) + 17}>Above</text><text x={right - 8} y={y(0) - 7} textAnchor="end">Ear height</text>
  </g>
}

// The same picture as in the column on the right, which the browser has decoded already.
function Film({ lay }: { lay: PictureLay }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let last = -1
    const el = canvas.current!, sharp = Math.min(2, devicePixelRatio || 1), c = el.getContext('2d')!
    el.width = lay.wide * sharp; el.height = lay.high * sharp
    return onFrame(() => {
      const v = shown.video
      if (!v || v.readyState < 2 || v.currentTime === last) return
      last = v.currentTime
      c.drawImage(v, 0, 0, el.width, el.height)
    })
  }, [lay])
  return <canvas ref={canvas} className="film" aria-hidden="true" style={{ left: lay.x(30), top: lay.y(17), width: lay.wide, height: lay.high }} />
}
