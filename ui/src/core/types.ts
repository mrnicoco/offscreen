// The project file, as engine/README.md describes it. The server checks every edit, so these types only help while writing.
import type { Json, Obj, Op } from '../../../server/src/address.ts'
export type { Json, Obj, Op }

export type CurvePoint = [seconds: number, offset: number, shape?: 'line' | 'hold' | 'smooth']
export type Modulator = {
  id?: string; type: 'lfo' | 'envelope' | 'follow' | 'signal' | 'velocity' | 'key' | 'random' | 'control'; control?: string; bypass?: boolean; shape?: string; seed?: number; every_beats?: number; every_frames?: number
  every_note?: boolean; track?: string; signal?: string
  [setting: string]: Setting | string | boolean | undefined
}
export type Setting = number | { value?: number; curve?: CurvePoint[]; modulators?: Modulator[] }

export type Shape = { gain_db?: number; fade_in_s?: number; fade_out_s?: number }
export type Clip = Shape & { id: string; name?: string; start?: number; offset?: number; length?: number; layers?: string[]; mute?: boolean }
export type Placement = Shape & {
  id: string; pattern: string; beat?: number; beats?: number; offset?: number; transpose?: number; velocity?: number; layers?: string[]; mute?: boolean
}
export type Note = { id?: string; beat?: number; beats?: number; pitch: number | string; velocity?: number }
export type Control = { id: string; points: [beat: number, value: number][] }
export type Pattern = { id: string; name?: string; colour?: string; beats: number; notes?: Note[]; controls?: Control[] }

export type Source = {
  type: string; placements?: Placement[]; notes?: (Note | { start?: number; length?: number; pitch: number | string; velocity?: number })[]
  file?: string; loop?: boolean; wave?: string; oscillators?: Obj[]
  [setting: string]: unknown
}
export type Effect = { id?: string; type: string; bypass?: boolean; [setting: string]: unknown }
export type Send = { id?: string; to: string; level_db?: Setting; before_fader?: boolean }
export type Layer = {
  id: string; name?: string; kind?: 'layer' | 'track' | 'group' | 'bus'; colour?: string
  start?: number; mute?: boolean; solo?: boolean; level_db?: Setting; pan?: Setting
  source?: Source; children?: Layer[]; clips?: Clip[]; inserts?: Effect[]; sends?: Send[]
  azimuth_deg?: Setting; elevation_deg?: Setting; distance_m?: Setting; width_deg?: Setting  // around the listener
  key?: number | string; choke?: string; gated?: boolean
}
export type Comment = { id: string; at_seconds: number; address?: string; text: string; by?: string; done?: boolean }
export type Marker = { id: string; at_seconds: number; name?: string; kind?: 'scene' | 'cue' }
export type Film = { file: string; name?: string; fps?: number; width?: number; height?: number; offset_s?: number }
export type Signal = { id: string; name?: string; rate: number; values: number[] }  // 0 to 1, measured in the film

export type Project = {
  offscreen: 1; name?: string; about?: string; fps?: number; length_seconds: number
  tempo?: { beat: number; bpm: number }[]; signatures?: { beat: number; beats: number; unit: number }[]
  patterns?: Pattern[]; master?: Pick<Layer, 'inserts' | 'level_db' | 'pan'>; tracks: Layer[]
  comments?: Comment[]; markers?: Marker[]; film?: Film; signals?: Signal[]
}

// A step of the history. The server sends the operations of new steps only.
export type Edit = { n: number; at: string; by: string; label: string; ops?: Op[]; undoes?: number[] }

export type Spec = { initial: number; low: number; high: number; unit: string; depth?: true; reads?: string[]; steps?: number; round?: true }  // a depth counts both ways from zero, and what is round goes on after its end
export type Specs = Record<string, Spec>
export type Catalogue = {
  layer: Specs; place?: Specs; send: Specs; sources: Record<string, Specs>; oscillator: Specs; sampler_group?: Specs; effects: Record<string, Specs>
  equaliser_band: Specs; modulators: Record<string, Specs>; drum_kit: Layer[]
  choices?: Choices
  parameters?: Record<string, Parameter[]>  // of the plugins that the studio PC described, by their class
}
// A plugin of the studio PC, and one of its settings, from 0 to 1. `reads` is how a few evenly spaced values are written.
export type Update = { state: 'none' | 'loading' | 'ready' | 'installing' | 'failed'; version: string }
export type Plugin = { plugin: string; name: string; maker?: string; version?: string; instrument?: boolean; problem?: string }
export type Parameter = { id: string; name: string; initial: number; value?: number; unit?: string; group?: string; steps?: number; reads?: string[] }
// What is chosen from a list instead of set to a number, by the name of the setting. The first one is the standard.
export type Options = Record<string, (string | number | boolean)[]>
export type Choices = { layer: Options; pad: Options; send: Options; oscillator: Options; sampler_group?: Options; equaliser_band: Options; sources: Record<string, Options>; effects: Record<string, Options>; modulators: Record<string, Options> }

export const baseOf = (setting: Setting | undefined, initial = 0) => (typeof setting === 'object' ? setting.value : setting) ?? initial
export const nameOf = (item: { id?: string; name?: string; type?: string }) => item.name ?? readable(item.id ?? item.type ?? '')
export const readable = (id: string) => (id.charAt(0).toUpperCase() + id.slice(1)).replace(/[-_]+/g, ' ')
