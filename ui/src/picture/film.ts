// Brings a film into the project: reads it here, sends it in parts, and measures what a sound can follow.
import { get } from '../core/server.ts'
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import type { Film, Marker, Obj, Op, Signal } from '../core/types.ts'
import { slug } from '../sound/edits.ts'
import { bring } from '../timeline/recordings.ts'
import { cutsOf, difference, evenly, find, light, type Measured, patchAt, rate, signalsOf } from './measure.ts'

export const work = new Store<{ doing: string | null; share: number }>({ doing: null, share: 0 })
const local = new Map<string, string>()  // films that this page has just read, by their name in the project
export const addressOf = (film: Film) => local.get(`${studio.state.id}/${film.file}`) ?? `/files/${studio.state.id}/${film.file}`

const event = (on: EventTarget, name: string, failed = 'error') => new Promise<void>((done, fail) => {
  const stop = new AbortController()
  on.addEventListener(name, () => { stop.abort(); done() }, stop)
  on.addEventListener(failed, () => { stop.abort(); fail(new Error('this browser can\'t read the film. An MP4 with H.264 works everywhere')) }, stop)
})
async function openVideo(address: string): Promise<HTMLVideoElement> {
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto', src: address })
  await event(video, 'loadeddata')
  return video
}
const close = (video: HTMLVideoElement) => { video.pause(); video.removeAttribute('src'); video.load() }

const known = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
// Frames per second, measured from the first frames, as browsers don't tell.
async function speedOf(video: HTMLVideoElement): Promise<number> {
  const times: number[] = []
  await new Promise<void>(done => {
    const timer = setTimeout(done, 3000), next = (_: number, { mediaTime }: { mediaTime: number }) => {
      times.push(mediaTime)
      if (times.length < 24) video.requestVideoFrameCallback(next); else { clearTimeout(timer); done() }
    }
    video.requestVideoFrameCallback(next)
    video.playbackRate = 0.5  // slow enough that no frame is left out
    void video.play().catch(done)
  })
  video.pause(); video.playbackRate = 1
  const steps = times.slice(1).map((t, i) => t - times[i]!).filter(s => s > 0.005).sort((a, b) => a - b), step = steps[steps.length >> 1]
  if (!step) return 25
  // Many steps together tell 23.976 from 24.
  const exact = steps.filter(s => s < step * 1.5), fps = exact.length / exact.reduce((a, b) => a + b, 0)
  return known.toSorted((a, b) => Math.abs(a - fps) - Math.abs(b - fps))[0]!
}

const part = 50_000_000
async function send(address: string, file: File, tell: (share: number) => void): Promise<void> {
  if (file.size <= part) { await get(address, { method: 'PUT', body: file }); return tell(1) }
  // An upload that was cut off goes on where it stopped.
  let from = await get<{ size: number; whole: boolean }>(address).then(a => (a.whole ? file.size : a.size % part ? 0 : a.size), () => 0), tries = 0
  while (from < file.size) {
    try {
      await get(`${address}?from=${from}&size=${file.size}`, { method: 'PUT', body: file.slice(from, from + part) })
      from = Math.min(file.size, from + part); tries = 0
      tell(from / file.size)
    } catch (e) { if (++tries > 3) throw e; await new Promise(r => setTimeout(r, 1000 * tries)) }
  }
}

export async function bringFilm(file: File) {
  const id = studio.state.id!, ending = /\.(mp4|mov|webm)$/i.exec(file.name)?.[1]?.toLowerCase()
  if (!ending) return studio.tell('A film has to be an MP4, MOV or WebM file')
  if (work.state.doing) return studio.tell('A film is being read already')
  const name = file.name.replace(/\.[^.]+$/, ''), kept = `film/${slug(name) || 'film'}-${file.size.toString(36)}.${ending}`, address = URL.createObjectURL(file)
  const mine = () => studio.state.id === id
  try {
    work.set({ doing: 'Reading the film', share: 0 })
    const video = await openVideo(address), fps = await speedOf(video), seconds = Math.round(video.duration * fps) / fps
    const film: Film = { file: kept, name, fps, width: video.videoWidth, height: video.videoHeight }
    local.set(`${id}/${kept}`, address)
    work.set({ doing: 'Sending the film' })
    await send(`/api/projects/${id}/${kept}`, file, share => work.set({ share }))
    if (!mine()) return
    const { project } = studio.state, old = project!.film
    studio.edit(old ? `New film: ${name}` : `Film: ${name}`, [
      { op: 'set', at: 'film', value: film as unknown as Obj }, { op: 'set', at: 'fps', value: fps }, { op: 'set', at: 'length_seconds', value: Number(seconds.toFixed(4)) },
    ])
    await measure(video, fps, mine)
    close(video)
    if (!old && mine() && file.size < 700e6) void addSound(file)
  } catch (e) { studio.tell((e as Error).message) } finally { work.set({ doing: null, share: 0 }) }
}

// The sound that the film came with, such as the dialogue, becomes a track.
async function addSound(file: File) {
  try { await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.slice(0).arrayBuffer()) } catch { return }  // a film without sound
  const group = studio.state.project?.tracks.find(t => t.id === 'dialogue' && t.kind === 'group')
  await bring([new File([file], `${file.name.replace(/\.[^.]+$/, '')} sound.${file.name.split('.').at(-1)}`)], 0, group ? 'dialogue' : '')
}

// ----- Measuring -----

const small = { wide: 96, high: 54 }
function reader(video: HTMLVideoElement, wide: number, high: number): (from?: CanvasImageSource) => Uint8Array {
  const canvas = new OffscreenCanvas(wide, high), c = canvas.getContext('2d', { willReadFrequently: true })!
  return (from = video) => {
    c.drawImage(from, 0, 0, wide, high)
    const { data } = c.getImageData(0, 0, wide, high), out = new Uint8Array(wide * high)
    for (let i = 0; i < out.length; ++i) out[i] = (data[4 * i]! * 77 + data[4 * i + 1]! * 150 + data[4 * i + 2]! * 29) >> 8
    return out
  }
}
async function goTo(video: HTMLVideoElement, seconds: number) {
  if (Math.abs(video.currentTime - seconds) < 1e-4 && !video.seeking) return
  const there = event(video, 'seeked')
  video.currentTime = seconds
  await there
}

async function measure(video: HTMLVideoElement, fps: number, mine: () => boolean) {
  work.set({ doing: 'Looking for cuts and movement', share: 0 })
  const read = reader(video, small.wide, small.high), all: Measured[] = []
  let before: Uint8Array | undefined
  const take = (time: number) => {
    // While it plays fast, the picture can already be a later one than the browser says, so its own time counts.
    let frame: VideoFrame | undefined
    try { frame = new VideoFrame(video) } catch { /* an older browser */ }
    const at = frame ? frame.timestamp / 1e6 : time, grey = read(frame)
    frame?.close()
    if (at <= (all.at(-1)?.at ?? -1)) return
    all.push({ at, change: before ? difference(before, grey) : 0, light: light(grey) })
    before = grey
  }
  await goTo(video, 0)
  // Playing fast is much quicker than jumping from frame to frame. Left out frames do no harm.
  await new Promise<void>(done => {
    const next = (_: number, { mediaTime }: { mediaTime: number }) => {
      take(mediaTime)
      work.set({ share: mediaTime / video.duration })
      if (video.ended || !mine()) done(); else video.requestVideoFrameCallback(next)
    }
    video.requestVideoFrameCallback(next)
    video.addEventListener('ended', () => done(), { once: true })
    video.playbackRate = 4
    video.play().catch(() => done())
  })
  video.pause()
  if (!mine() || all.length < 3) return
  const seconds = video.duration, cuts = cutsOf(all), at: number[] = []
  for (const cut of cuts) at.push(await exactly(video, read, cut, fps))
  const { motion, brightness } = signalsOf(all, cuts, seconds), project = studio.state.project!
  const ops: Op[] = keep([{ id: 'motion', rate, values: motion }, { id: 'brightness', rate, values: brightness }])
  if (!project.markers?.some(m => m.kind !== 'cue')) {
    const scenes: Marker[] = [0, ...at].map((s, i) => ({ id: `scene-${i + 1}`, at_seconds: Number((Math.round(s * fps) / fps).toFixed(5)), name: `Scene ${i + 1}`, kind: 'scene' }))
    for (const m of scenes) ops.push({ op: 'add', to: 'markers', item: m as unknown as Obj })
  }
  studio.edit(`${at.length + 1} scenes, movement and brightness of the film`, ops)
}
// Adds signals, or puts them in the place of older ones.
function keep(signals: Signal[]): Op[] {
  const old = studio.state.project!.signals ?? []
  return signals.map((s): Op => (old.some(o => o.id === s.id) ? { op: 'set', at: `signals/${s.id}`, value: s as unknown as Obj } : { op: 'add', to: 'signals', item: s as unknown as Obj }))
}
// The frame that begins the new scene, between two pictures of which one is before and one after the cut.
async function exactly(video: HTMLVideoElement, read: () => Uint8Array, cut: { from: number; to: number }, fps: number): Promise<number> {
  const half = 0.5 / fps
  let a = Math.max(0, Math.round((cut.from - 0.08) * fps)), b = Math.min(Math.round(video.duration * fps) - 1, Math.round((cut.to + 0.25) * fps))
  await goTo(video, a / fps + half); const first = read()
  await goTo(video, b / fps + half); const second = read()
  while (b - a > 1) {
    const middle = (a + b) >> 1
    await goTo(video, middle / fps + half)
    const now = read()
    if (difference(now, first) < difference(now, second)) a = middle; else b = middle
  }
  return b / fps
}

export type Way = { at: number; x: number; y: number }[]

// Follows what is at x, y (0 to 1) through its scene, forwards and backwards from now.
export async function followPoint(x: number, y: number) {
  const { project, id } = studio.state, film = project!.film
  if (!film || work.state.doing) return
  const now = studio.now(), scenes = (project!.markers ?? []).filter(m => m.kind !== 'cue').map(m => m.at_seconds).sort((a, b) => a - b)
  const from = scenes.findLast(s => s <= now + 0.01) ?? 0, to = scenes.find(s => s > now + 0.01) ?? project!.length_seconds, shift = film.offset_s ?? 0
  const wide = 320, high = Math.round(320 * (film.height ?? 9) / (film.width ?? 16)), half = 0.5 / (film.fps ?? 25)
  work.set({ doing: 'Following the point', share: 0 })
  try {
    const video = await openVideo(addressOf(film)), read = reader(video, wide, high), way: Way = [{ at: now, x, y }]
    await goTo(video, now + shift + half)
    const first = patchAt(read(), wide, high, x * wide, y * high)
    for (const step of [1 / rate, -1 / rate]) {
      let px = x * wide, py = y * high, vx = 0, vy = 0, patch = first, lost = 0
      for (let t = now + step; t >= from && t < to - half; t += step) {
        await goTo(video, t + shift + half)
        const grey = read(), found = find(grey, wide, high, patch, px + vx, py + vy, 16)
        if (found.off > 0.13) { if (++lost > 3) break; continue }  // hidden for a moment, or gone
        lost = 0; vx = (found.x - px) * 0.7; vy = (found.y - py) * 0.7; px = found.x; py = found.y
        // The thing may turn or change its light, so what is looked for changes slowly too.
        const seen = patchAt(grey, wide, high, px, py)
        patch = { size: patch.size, grey: patch.grey.map((v, i) => v * 0.85 + seen.grey[i]! * 0.15) }
        way.push({ at: t, x: px / wide, y: py / high })
        work.set({ share: way.length * step * Math.sign(step) / (to - from) })
        if (studio.state.id !== id) return
      }
    }
    close(video)
    way.sort((a, b) => a.at - b.at)
    if (way.length < 4) return studio.tell('The point was lost at once. Click something with a clear edge')
    const used = new Set(studio.state.project!.signals?.map(s => s.id)), seconds = project!.length_seconds
    let n = 1
    while (used.has(`point-${n}-x`)) ++n
    const values = (of: (p: Way[number], i: number) => number) => evenly(way.map((p, i) => ({ at: p.at, value: of(p, i) })), seconds).map(v => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000)
    const speeds = way.map((p, i) => { const q = way[Math.max(0, i - 1)]!, r = way[Math.min(way.length - 1, i + 1)]!; return Math.hypot(r.x - q.x, (r.y - q.y) * high / wide) / Math.max(0.01, r.at - q.at) }), most = Math.max(...speeds, 1e-6)
    studio.edit(`Followed point ${n}`, keep([
      { id: `point-${n}-x`, rate, values: values(p => p.x) }, { id: `point-${n}-y`, rate, values: values(p => 1 - p.y) }, { id: `point-${n}-speed`, rate, values: values((_, i) => speeds[i]! / most) },
    ]))
    studio.tell(`Point ${n} is followed for ${(way.at(-1)!.at - way[0]!.at).toFixed(1)} seconds. Drag it onto any knob.`)
  } catch (e) { studio.tell((e as Error).message) } finally { work.set({ doing: null, share: 0 }) }
}
