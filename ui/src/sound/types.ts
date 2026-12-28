// The project as the sound editor walks through it: plain objects, because an address can lead anywhere in them.
import type { Catalogue, Json, Obj, Op, Spec, Specs } from '../core/types.ts'
export type { Catalogue, Json, Obj, Op, Spec, Specs }

export const isObj = (x: Json | undefined): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)
export const objects = (x: Json | undefined): Obj[] => (Array.isArray(x) ? x.filter(isObj) : [])
export const idOf = (x: Obj): string => String(x.id ?? (x.to === undefined ? (x.type ?? '') : `to-${x.to}`))
export const join = (at: string, name: string) => (at ? `${at}/${name}` : name)
