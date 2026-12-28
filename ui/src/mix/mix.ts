// The places of the open project at the moment that is heard, and the hand that moves them.
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { layerTime, readingOf } from '../sound/live.ts'
import type { Obj } from '../sound/types.ts'
import { held, type Lay, names, type Place, put, recorded, type Sound, sounds, type Taken, together } from './place.ts'

export const mix = new Store<{ recording: boolean }>({ recording: false })

export const root = () => studio.state.project as unknown as Obj
let listed: { project: Obj; all: Sound[]; heard: Sound[] } | undefined
function list() {
  const project = root()
  return listed?.project === project ? listed : (listed = { project, all: sounds(project, true), heard: sounds(project) })
}
export const allSounds = () => list().all
export const heardSounds = () => list().heard
const specs = () => studio.state.catalogue!.place!

// `now` is a moment of the film. The time of each layer counts from its own start.
export function ownPlace(at: string, now = studio.now()): Place {
  const t = layerTime(at, now), read = (key: keyof Place) => readingOf(`${at}/${names[key]}`)?.read(t) ?? 0
  return { az: read('az'), el: read('el'), d: read('d'), w: read('w') }
}
export const placeAt = (sound: Sound, now?: number): Place => together(ownPlace(sound.at, now), sound.groups.map(g => ownPlace(g, now)))
const fresh = (sound: Sound) => allSounds().find(s => s.at === sound.at) ?? sound  // with what the hand changed so far

export function putTo(sound: Sound, to: Partial<Place>) {
  const s = fresh(sound)
  return put(s, specs(), { own: ownPlace(s.at), heard: placeAt(s) }, to)
}

// Follows the hand until `end`. While the project plays and "Record a movement" is on, the way is written down.
export function carry(sound: Sound) {
  const gesture = studio.gesture(), before = sound, writes = mix.state.recording && studio.state.playing
  let taken: Taken[] = [], timer = 0, wanted: Partial<Place> = {}, over = false
  const ownFor = (to: Partial<Place>): Partial<Place> => {  // without what the groups do
    const g = together({ az: 0, el: 0, d: 2, w: 0 }, sound.groups.map(a => ownPlace(a)))
    return { ...(to.az === undefined ? {} : { az: to.az - g.az }), ...(to.el === undefined ? {} : { el: to.el - g.el }), ...(to.d === undefined ? {} : { d: to.d / (g.d / 2) }) }
  }
  const note = () => {
    const t = layerTime(sound.at), own = ownFor(wanted)
    if (over) return
    if (t < 0) return gesture.update(putTo(sound, wanted))  // a path begins with its sound
    if (taken.length && t < taken.at(-1)!.t) { over = true; return }  // the loop turned, and one way is enough
    taken.push({ t, own })
    gesture.update(held(before, own))
  }
  return {
    move(to: Partial<Place>) {
      wanted = to
      if (!writes) return gesture.update(putTo(sound, to))
      if (!timer) { note(); timer = window.setInterval(note, 40) }
    },
    end(label: string) {
      clearInterval(timer)
      const ops = writes ? recorded(before, specs(), taken) : []
      if (ops.length) gesture.update(ops)
      gesture.commit(ops.length ? `Recorded the movement of ${sound.name}` : label)
      if (ops.length) mix.set({ recording: false })
    },
    cancel() { clearInterval(timer); gesture.cancel() },
  }
}

// Brings a sound from under the mouse to where the mouse goes.
export function dragOn(sound: Sound, lay: Lay, x: number, y: number) {
  const [px, py] = lay.to(placeAt(sound)), carried = carry(sound)
  return { ...carried, to: (nx: number, ny: number) => carried.move(lay.from(px + nx - x, py + ny - y)) }
}

export const isQuiet = (sound: Sound): boolean => {
  const all = allSounds(), chain = [sound.at, ...sound.groups].map(at => all.find(s => s.at === at)?.layer)
  if (chain.some(l => l?.mute === true)) return true
  const soloed = JSON.stringify(root().tracks).includes('"solo":true')
  return soloed && sound.kind !== 'bus' && !chain.some(l => l?.solo === true)
}
