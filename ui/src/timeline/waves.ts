// The outline of every sound, measured by the engine and kept until the sound changes.
import { useSyncExternalStore } from 'react'
import { studio } from '../core/studio.ts'
import type { Layer } from '../core/types.ts'
import { guess } from './rows.ts'

export type Wave = { rate: number; peaks: ArrayLike<number>; seconds: number }
type Known = { sound: string; layer: Layer; wave?: Wave; timer?: ReturnType<typeof setTimeout> }

const known = new Map<string, Known>(), listeners = new Set<() => void>()
let version = 0, project: string | null = null

// Everything about a layer that its outline depends on. Where it plays, and how loud, does not matter.
function soundOf(layer: Layer): string {
  const { clips: _c, name: _n, colour: _k, start: _s, mute: _m, solo: _o, level_db: _l, pan: _p, sends: _e, azimuth_deg: _a, elevation_deg: _h, distance_m: _d, width_deg: _w, ...sound } = layer
  return JSON.stringify(sound)
}
function ask(at: string, entry: Known) {
  const id = project
  studio.waveform(at).then(({ rate, peaks }) => {
    if (project !== id || known.get(at) !== entry) return
    entry.wave = { rate, peaks, seconds: peaks.length / rate }
    ++version
    for (const l of listeners) l()
  }, () => {})
}

export function waveOf(at: string, layer: Layer): Wave | undefined {
  if (studio.state.id !== project) { known.clear(); project = studio.state.id }
  const old = known.get(at)
  if (old?.layer === layer) return old.wave
  const sound = old && Object.keys(old.layer).every(k => k === 'clips' || k === 'start' || (old.layer as never)[k] === (layer as never)[k]) ? old.sound : soundOf(layer)
  if (old?.sound === sound) { old.layer = layer; return old.wave }
  clearTimeout(old?.timer)
  // The old outline stays until the new one is there, and a knob that turns does not ask for hundreds of them.
  const entry: Known = { sound, layer, ...(old?.wave ? { wave: old.wave } : {}) }
  entry.timer = setTimeout(() => ask(at, entry), old ? 500 : 0)
  known.set(at, entry)
  return entry.wave
}
// How long a layer sounds.
export const lasts = (at: string, layer: Layer): number => waveOf(at, layer)?.seconds || guess(layer)

export const useWaves = () => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => version)
