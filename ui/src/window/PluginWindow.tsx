// The window of a plugin of the studio PC, on this page. The PC sends what changes in it, and takes the mouse and the keys.
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFound } from '../controls/useFound.ts'
import { pull } from '../core/drag.ts'
import type { Area, Picture } from '../core/server.ts'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { Collector, keyOf, keysOf, mac, Notches } from './hand.ts'
import { view } from './view.ts'
import './window.css'

export function PluginWindow() {
  const at = useStore(view, v => v.at)
  useEffect(() => () => view.set({ at: null }), [])
  return at && <Shown key={at} at={at} />
}

function Shown({ at }: { at: string }) {
  const found = useFound(at), open = useStudio(s => s.windows.includes(at)), opening = useStudio(s => s.opening.includes(at)), there = useStudio(s => !!s.computer && s.connection === 'open')
  const [place, setPlace] = useState({ x: 0, y: 0 }), ready = open && there, was = useRef(false), away = useRef(false)

  const gone = !found
  useEffect(() => {
    if (gone) return view.set({ at: null })
    if (!there) { away.current = true; return }
    if (away.current) { away.current = false; if (!opening) studio.openWindow(at, true); return }  // the PC is back
    if (open) was.current = true
    else if (!opening) view.set({ at: null })  // somebody closed it, or it could not open
  }, [gone, there, open, opening, at])

  return <section className="plugin-window" aria-label={`Window of ${found?.name ?? 'the plugin'}`} style={{ translate: `calc(-50% + ${place.x}px) calc(-50% + ${place.y}px)` }}>
    <header onPointerDown={e => {
      if ((e.target as Element).closest('button')) return
      const reach = (n: number, room: number) => Math.max(-room / 2 + 40, Math.min(room / 2 - 40, n))
      pull(e, { move: (dx, dy) => setPlace({ x: reach(place.x + dx, innerWidth), y: reach(place.y + dy, innerHeight) }), end() {}, cancel: () => setPlace(place) })
    }}>
      <h3 className="grow cut">{found?.name}</h3>
      <button className="button small" onClick={() => { studio.openWindow(at, false); view.set({ at: null }) }}>Close</button>
    </header>
    {ready ? <Live at={at} /> : <p className="waits soft" role="status">{!there ? 'The studio PC is away. The window comes back with it…' : was.current ? 'Closing…' : 'The studio PC opens the window. Large plugins take a while…'}</p>}
  </section>
}

function Live({ at }: { at: string }) {
  const [panes, setPanes] = useState<Area[]>([]), [room, setRoom] = useState(() => ({ wide: innerWidth, high: innerHeight }))
  const box = useRef<HTMLDivElement>(null), sheets = useRef(new Map<number, HTMLCanvasElement>()), hand = useRef<Collector>(undefined)
  const inHand = useRef<{ pane: Area; button: number }>(undefined), notches = useRef(new Notches()), typing = useRef(false)
  const main = panes[0], scale = main ? Math.min(1, (room.wide - 32) / main.wide, (room.high - 100) / main.high) : 1

  useEffect(() => {
    const collector = hand.current = new Collector(h => studio.hand(at, h)), stop = new AbortController(), o = { signal: stop.signal }
    let last = -1, drawn: Promise<unknown> = Promise.resolve(), over = false
    studio.pictures = (p, files) => {
      if (p.at !== at || (!p.whole && p.n !== last + 1)) { if (p.at === at && last >= 0) { last = -1; collector.whole() } return }  // one is missing
      last = p.n
      const images = decoded(p, files)
      drawn = drawn.then(async () => {
        const list = await images
        if (over) return
        draw(p, list, sheets.current)
        setPanes(old => JSON.stringify(old) === JSON.stringify(p.panes) ? old : p.panes)
        collector.saw(p.n)
      }).catch(() => { last = -1; collector.whole() })
    }
    const look = () => { if (document.hidden) collector.stop(); else collector.whole() }
    look()
    document.addEventListener('visibilitychange', look, o)
    addEventListener('resize', () => setRoom({ wide: innerWidth, high: innerHeight }), o)
    box.current!.focus({ preventScroll: true })
    // React listens to the wheel without a say in scrolling.
    box.current!.addEventListener('wheel', e => {
      e.preventDefault()
      const n = notches.current.take(e), p = n && spot(e)
      if (p) collector.do({ do: 'wheel', x: p.x, y: p.y, ...n, keys: keysOf(e) })
    }, { ...o, passive: false })
    return () => { over = true; stop.abort(); studio.pictures = undefined; collector.stop() }
  }, [at])

  // Where the mouse is in the window on the PC. While a button is held, the pane where that began counts.
  const now = useRef({ panes, scale })
  now.current = { panes, scale }
  function spot(e: { target: EventTarget | null; clientX: number; clientY: number }) {
    const id = Number((e.target as HTMLElement).dataset?.pane), pane = inHand.current?.pane ?? now.current.panes.find(p => p.id === id), sheet = pane && sheets.current.get(pane.id)
    const corner = sheet?.isConnected ? sheet.getBoundingClientRect() : undefined
    if (!pane || !corner) return
    const inside = (n: number) => Math.max(-9e4, Math.min(9e4, Math.round(n)))
    return { pane, x: inside(pane.x + (e.clientX - corner.left) / now.current.scale), y: inside(pane.y + (e.clientY - corner.top) / now.current.scale) }
  }
  const down = (e: PointerEvent) => {
    const p = spot(e)
    if (!p || inHand.current || e.button > 2) return
    e.preventDefault(); box.current!.focus({ preventScroll: true }); box.current!.setPointerCapture(e.pointerId)
    const right = mac && e.ctrlKey && e.button === 0, button = right ? 2 : e.button
    typing.current = false
    inHand.current = { pane: p.pane, button }
    hand.current!.do({ do: 'down', x: p.x, y: p.y, button, keys: right ? keysOf({ ...pick(e), ctrlKey: false }) : keysOf(e) })
  }
  const move = (e: PointerEvent) => { const p = spot(e); if (p) hand.current!.do({ do: 'move', x: p.x, y: p.y, keys: keysOf(e) }) }
  const up = () => { if (inHand.current) hand.current!.do({ do: 'up', button: inHand.current.button }); inHand.current = undefined }

  return <div ref={box} className="live" tabIndex={0} role="application" aria-label="Window of the plugin on the studio PC" style={main ? { width: main.wide * scale, height: main.high * scale } : undefined}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onLostPointerCapture={up} onContextMenu={e => e.preventDefault()}
    onKeyDown={e => {
      const k = keyOf(e)
      if (!k) return
      if (k.key === ' ' && !typing.current) return  // plays and pauses, as everywhere, unless a name is being typed
      if (k.keys & 2 && /^[rtwnlq]$/.test(k.key)) return  // for the browser
      if (k.key.length === 1 && !k.keys) typing.current = true
      if (k.key === 'Enter' || k.key === 'Escape') typing.current = false
      e.preventDefault(); e.stopPropagation()
      hand.current!.do({ do: 'key', ...k })
    }}>
    {!main && <p className="waits soft" role="status">Waiting for the picture…</p>}
    {panes.map((p, i) => <Sheet key={p.id} pane={p} scale={scale} beside={i > 0} sheets={sheets.current} />)}
  </div>
}

const pick = (e: PointerEvent) => ({ shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey })

// The canvases are made by `draw`, because a picture comes before React knows of its pane.
function Sheet({ pane, scale, beside, sheets }: { pane: Area; scale: number; beside: boolean; sheets: Map<number, HTMLCanvasElement> }) {
  const place = useRef<HTMLDivElement>(null), [shift, setShift] = useState({ x: 0, y: 0 })
  useLayoutEffect(() => { const sheet = sheets.get(pane.id); if (sheet && sheet.parentElement !== place.current) place.current!.replaceChildren(sheet) })
  // A menu can reach out of this page, where nobody could click on it.
  useLayoutEffect(() => {
    if (!beside) return
    const r = place.current!.getBoundingClientRect(), into = (from: number, to: number, room: number) => Math.max(8 - from, Math.min(0, room - 8 - to))
    setShift({ x: into(r.left - shift.x, r.right - shift.x, innerWidth), y: into(r.top - shift.y, r.bottom - shift.y, innerHeight) })
  }, [pane.x, pane.y, pane.wide, pane.high, scale, beside])
  return <div ref={place} className="sheet" data-beside={beside || undefined} style={{ left: pane.x * scale + shift.x, top: pane.y * scale + shift.y, width: pane.wide * scale, height: pane.high * scale }} />
}

function decoded(p: Picture, files: Uint8Array<ArrayBuffer>): Promise<ImageBitmap[]> {
  let from = 0
  return Promise.all(p.parts.map(({ size }) => createImageBitmap(new Blob([files.subarray(from, from += size)]))))
}
function draw(p: Picture, images: ImageBitmap[], sheets: Map<number, HTMLCanvasElement>) {
  for (const id of sheets.keys()) if (!p.panes.some(x => x.id === id)) sheets.delete(id)
  for (const { id, wide, high } of p.panes) {
    let sheet = sheets.get(id)
    if (!sheet) { sheets.set(id, sheet = document.createElement('canvas')); sheet.dataset.pane = String(id) }
    if (sheet.width !== wide || sheet.height !== high) { sheet.width = wide; sheet.height = high }
  }
  p.parts.forEach((part, i) => { sheets.get(part.id)?.getContext('2d')!.drawImage(images[i], part.x, part.y); images[i].close() })
}
