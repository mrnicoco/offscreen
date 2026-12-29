import { useEffect, useRef, useState } from 'react'
import { openMenu } from '../controls/menu.tsx'
import { startDrag } from '../core/drag.ts'
import { onFrame } from '../core/frame.ts'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import type { Signal } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import { addressOf, bringFilm, followPoint, work } from './film.ts'
import './picture.css'

const none: Signal[] = []
export const shown: { video: HTMLVideoElement | null } = { video: null }  // for others who draw the same picture
const nameOfSignal = (id: string) => {
  const point = /^point-(\d+)-(x|y|speed)$/.exec(id)
  if (point) return `Point ${point[1]} ${{ x: '↔', y: '↕', speed: 'speed' }[point[2] as 'x']}`
  return { motion: 'Movement', brightness: 'Brightness' }[id] ?? id
}
const says = (id: string) => (/-x$/.test(id) ? 'where the point is, from left to right' : /-y$/.test(id) ? 'how high the point is' : /-speed$/.test(id) ? 'how fast the point goes' : id === 'motion' ? 'how much moves in the picture' : id === 'brightness' ? 'how bright the picture is' : id)

export function Picture() {
  const film = useStudio(s => s.project!.film), signals = useStudio(s => s.project!.signals) ?? none, { doing, share } = useStore(work, s => s)
  const file = useRef<HTMLInputElement>(null), frame = useRef<HTMLDivElement>(null), [pointing, setPointing] = useState(false), [over, setOver] = useState(false)
  useEffect(() => { if (pointing) studio.pause() }, [pointing])
  const take = (f?: File) => { if (f) void bringFilm(f) }
  return (
    <section className="picture" aria-label="Picture"
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); take(e.dataTransfer.files[0]) }}>
      <div ref={frame} className={`frame16${pointing ? ' pointing' : ''}${over ? ' over' : ''}`}
        onClick={e => {
          if (!pointing || !film) return
          const r = frame.current!.querySelector('video')!.getBoundingClientRect()
          setPointing(false)
          void followPoint((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)
        }}
        onDoubleClick={() => { if (!pointing && film) void frame.current!.requestFullscreen?.() }} title={film && !pointing ? 'Double-click for the full screen' : undefined}>
        {film ? <Video key={film.file} address={addressOf(film)} offset={film.offset_s ?? 0} fps={film.fps ?? 25} ratio={(film.width || 16) / (film.height || 9)} signals={signals} />
          : <button className="empty" onClick={() => file.current?.click()}><b>Drop your film here</b><span>or click to choose it. MP4, MOV or WebM</span></button>}
        {pointing && <span className="tip">Click what the sound should follow</span>}
        {doing && <span className="tip" role="status">{doing}{share > 0 ? `, ${Math.round(share * 100)} %` : '…'}</span>}
      </div>
      {film && (
        <div className="signals">
          {signals.map(s => <Chip key={s.id} signal={s} />)}
          <button className="button small" aria-pressed={pointing} disabled={!!doing} onClick={() => setPointing(!pointing)} title="Click a thing in the picture, and it is followed through the scene">Follow a point</button>
          <button className="button small quiet" aria-label="More about the film" title="More" aria-haspopup="menu" onClick={e => openMenu(e.currentTarget, [
            { label: 'Exchange the film…', run: () => file.current?.click() },
            { label: 'Show it in a window of its own', run: () => { void frame.current?.querySelector('video')?.requestPictureInPicture?.().catch((x: Error) => studio.tell(x.message)) } },
            { label: 'New scene at the playhead', run: () => addMarker('scene') }, { label: 'New cue at the playhead', run: () => addMarker('cue') },
          ])}>…</button>
        </div>
      )}
      <input ref={file} type="file" hidden accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" onChange={e => { take(e.target.files?.[0]); e.target.value = '' }} />
    </section>
  )
}

export function addMarker(kind: 'scene' | 'cue') {
  const { project } = studio.state, used = new Set(project!.markers?.map(m => m.id)), count = (project!.markers ?? []).filter(m => (m.kind ?? 'scene') === kind).length + 1
  let n = count
  while (used.has(`${kind}-${n}`)) ++n
  const name = `${kind === 'scene' ? 'Scene' : 'Cue'} ${n}`
  studio.edit(`New ${kind}: ${name}`, [{ op: 'add', to: 'markers', item: { id: `${kind}-${n}`, at_seconds: Number(studio.now().toFixed(5)), name, kind } }])
}

// The film runs beside the sound. The sound is the clock, and the picture catches up without being seen to.
function Video({ address, offset, fps, ratio, signals }: { address: string; offset: number; fps: number; ratio: number; signals: Signal[] }) {
  const video = useRef<HTMLVideoElement>(null), dots = useRef<SVGSVGElement>(null), points = signals.filter(s => /^point-\d+-x$/.test(s.id))
  useEffect(() => {
    const mine = shown.video = video.current
    return () => { if (shown.video === mine) shown.video = null }
  }, [])
  useEffect(() => {
    let wanted = -1
    return onFrame(() => {
      const v = video.current
      if (!v || v.readyState < 1) return
      const t = Math.min(Math.max(0, studio.now() + offset), v.duration || 0)
      if (studio.state.playing) {
        wanted = -1
        const drift = v.currentTime - t
        if (v.paused) { v.currentTime = t; void v.play().catch(() => {}) }
        else if (Math.abs(drift) > 0.25) { if (!v.seeking) v.currentTime = t + 0.05 }
        else v.playbackRate = Math.abs(drift) < 0.012 ? 1 : 1 - Math.max(-0.1, Math.min(0.1, drift * 1.5))
      } else {
        if (!v.paused) { v.pause(); v.playbackRate = 1 }
        const frame = Math.round(t * fps)
        if (frame !== wanted && !v.seeking) { wanted = frame; v.currentTime = Math.min((frame + 0.5) / fps, Math.max(0, v.duration - 0.001)) }  // the middle of a frame, so that no rounding shows its neighbour
      }
      dots.current?.querySelectorAll('circle').forEach((dot, i) => {
        const x = points[i], y = x && signals.find(s => s.id === x.id.replace(/x$/, 'y'))
        if (!x || !y) return
        const k = Math.round(studio.now() * x.rate), still = x.values[k] === x.values[k - 1] && x.values[k] === x.values[k + 1] && y.values[k] === y.values[k - 1] && y.values[k] === y.values[k + 1]
        dot.setAttribute('cx', String(100 * ratio * (x.values[k] ?? 0))); dot.setAttribute('cy', String(100 * (1 - (y.values[k] ?? 0))))
        dot.style.opacity = still ? '0' : '1'
      })
    })
  }, [address, offset, fps, ratio, signals])
  return (
    <div className="screen" style={{ aspectRatio: ratio }}>
      <video ref={video} src={address} muted playsInline preload="auto" onError={() => studio.tell('The film can\'t be shown. It may still be on its way')} />
      <svg ref={dots} viewBox={`0 0 ${100 * ratio} 100`} aria-hidden="true">{points.map(p => <circle key={p.id} r="3" />)}</svg>
    </div>
  )
}

// Something in the film that can move a sound. It is carried onto a knob.
function Chip({ signal }: { signal: Signal }) {
  const canvas = useRef<HTMLCanvasElement>(null), name = nameOfSignal(signal.id)
  useEffect(() => {
    let shown = -1
    return onFrame(() => {
      const el = canvas.current, frame = Math.round(studio.now() * 30)
      if (!el || frame === shown) return
      shown = frame
      const sharp = Math.min(2, devicePixelRatio || 1), w = 46, h = 18, c = el.getContext('2d')!
      el.width = w * sharp; el.height = h * sharp
      c.scale(sharp, sharp)
      const css = getComputedStyle(el)
      c.strokeStyle = css.getPropertyValue('--move-line'); c.lineWidth = 1.5; c.beginPath()
      for (let x = 0; x <= w; ++x) {
        const k = (studio.now() + (x - w / 2) / w * 3) * signal.rate, a = signal.values[Math.floor(k)] ?? signal.values[0] ?? 0, b = signal.values[Math.floor(k) + 1] ?? a
        c.lineTo(x, h - 2 - (h - 4) * (a + (b - a) * (k - Math.floor(k))))
      }
      c.stroke()
      c.fillStyle = css.color; c.fillRect(w / 2 - 0.5, 0, 1, h)
    })
  }, [signal])
  return (
    <button className="chip" title={`${name}: ${says(signal.id)}. Drag it onto a knob.`} aria-label={`${name}. Drag it onto a knob`} onPointerDown={e => {
      if (e.button) return
      const place = e.currentTarget
      startDrag(e, { kind: 'signal', id: signal.id }, { label: name, click: () => openMenu(place, [
        { title: `Drag it onto a knob: ${says(signal.id)}` },
        { label: 'Remove', disabled: JSON.stringify(studio.state.project!.tracks).includes(`"signal":"${signal.id}"`), hint: 'if no knob follows it', run: () => studio.edit(`Removed ${name}`, [{ op: 'remove', at: `signals/${signal.id}` }]) },
      ]) })
    }}><canvas ref={canvas} aria-hidden="true" />{name}</button>
  )
}
