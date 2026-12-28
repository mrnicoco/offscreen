// Finds and changes any part of a project by its address: the ids from the outside in, such as
// "boom/body/compressor/threshold_db/wobble/rate_hz". A list has an address too: "boom/body/inserts".

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Obj = { [key: string]: Json }
export type Op =
  | { op: 'set'; at: string; value: Json }
  | { op: 'unset'; at: string }
  | { op: 'add'; to: string; item: Obj; before?: string }
  | { op: 'remove'; at: string }
  | { op: 'move'; at: string; to: string; before?: string }

export class Mistake extends Error {}

// The engine looks for an id in these lists before it looks at the names of the settings.
const engineLists = ['tracks', 'children', 'inserts', 'sends', 'bands', 'oscillators', 'modulators', 'plugins', 'groups', 'zones']
const otherLists = ['clips', 'placements', 'patterns', 'controls', 'notes', 'comments', 'markers', 'signals']
const lists = new Set([...engineLists, ...otherLists])
const settingParts = new Set(['value', 'curve', 'modulators'])

export const isObj = (x: Json | undefined): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)
export function same(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]))
  if (!isObj(a) || !isObj(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && same(a[k], b[k]))
}
export const idOf = (item: Json): string | undefined =>
  !isObj(item) ? undefined : typeof item.id === 'string' ? item.id : typeof item.to === 'string' ? `to-${item.to}` : typeof item.type === 'string' ? item.type : undefined

type Place =
  | { in: 'object'; parent: Obj; key: string; value: Json | undefined }
  | { in: 'list'; parent: Json[]; index: number; value: Json; list: string }

const nothing = (address: string): never => { throw new Mistake(`there is nothing at "${address}"`) }

// `create` makes the settings and lists on the way that the project leaves out.
export function locate(project: Obj, address: string, create = false): Place {
  const parts = address.split('/')
  if (parts.some(p => p === '' || p === '__proto__' || p === 'constructor' || p === 'prototype')) throw new Mistake(`"${address}" is not an address`)
  let here: Json = project
  let place: Place | undefined
  for (let i = 0; i < parts.length; ++i) {
    const part = parts[i]
    const outside: string = parts.slice(0, i).join('/')
    if (Array.isArray(here)) {
      const index: number = here.findIndex(x => idOf(x) === part)
      if (index < 0) nothing(address)
      place = { in: 'list', parent: here, index, value: here[index], list: outside }
    } else if (isObj(here)) {
      const parent: Obj = here
      if (part === 'main' && parent.type === 'synth' && !parent.oscillators) {  // the oscillator that a synth has by default
        const standard: Json[] = [{ id: 'main', wave: 'saw' }]
        if (create) parent.oscillators = standard
        else { here = standard[0]; place = { in: 'list', parent: standard, index: 0, value: here, list: `${outside}/oscillators` }; continue }
      }
      const find = (names: string[]): Place | undefined => {
        for (const name of names) {
          const list = parent[name]
          if (!Array.isArray(list)) continue
          const index = list.findIndex(x => idOf(x) === part)
          if (index >= 0) return { in: 'list', parent: list, index, value: list[index], list: outside ? `${outside}/${name}` : name }
        }
      }
      place = find(engineLists) ?? (part in parent ? undefined : find(otherLists)) ?? { in: 'object', parent, key: part, value: parent[part] }
      if (place.in === 'object' && i + 1 < parts.length) {
        const next = parts[i + 1]
        if (settingParts.has(next) && create && (place.value === undefined || typeof place.value === 'number'))
          place.value = parent[part] = place.value === undefined ? {} : { value: place.value }
        else if (create && part === 'parameters' && 'plugin' in parent && place.value === undefined) place.value = parent[part] = {}
        else if (create && i === 0 && part === 'master' && place.value === undefined) place.value = parent[part] = {}  // every project has a master, even when it doesn't write one
        else if (next === 'value' && typeof place.value === 'number' && i + 2 === parts.length) return place  // a number is its own value
      }
    } else nothing(address)
    if (place!.value === undefined && i + 1 < parts.length) nothing(address)
    here = place!.value as Json
  }
  return place!
}

export function read(project: Obj, address: string): Json {
  const { value } = locate(project, address)
  return value === undefined ? nothing(address) : value
}

const isSetting = (x: Json | undefined): x is Obj => isObj(x) && Object.keys(x).length > 0 && Object.keys(x).every(k => settingParts.has(k))

function listAt(project: Obj, address: string): Json[] {
  const place = locate(project, address, true)
  if (place.in === 'object' && place.value === undefined) {
    if (!lists.has(place.key)) nothing(address)
    return (place.parent[place.key] = [])
  }
  if (!Array.isArray(place.value)) throw new Mistake(`"${address}" is not a list. A list address ends with its name, such as "boom/inserts"`)
  return place.value
}

function freeId(list: Json[], item: Obj, address: string): string {
  const name = typeof item.name === 'string' ? item.name.normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : ''
  const base = name || idOf(item) || address.split('/').at(-1)!.replace(/s$/, '')
  const used = new Set(list.map(idOf))
  let id = base
  for (let n = 2; used.has(id); ++n) id = `${base}-${n}`
  return id
}

function insert(project: Obj, to: string, item: Obj, before?: string): string {
  const list = listAt(project, to)
  const id = idOf(item)!
  if (list.some(x => idOf(x) === id)) throw new Mistake(`"${to}" already holds "${id}". Give the new item another id`)
  const index = before === undefined ? list.length : list.findIndex(x => idOf(x) === before)
  if (index < 0) throw new Mistake(`"${to}" holds no "${before}"`)
  list.splice(index, 0, item)
  return `${to}/${id}`
}

// Changes the project, and returns the operation as it was done and the one that takes it back.
export function apply(project: Obj, op: Op): { done: Op; back: Op } {
  switch (op.op) {
    case 'set': {
      const place = locate(project, op.at, true)
      const value = structuredClone(op.value)
      const done = { ...op, value: structuredClone(op.value) }
      if (place.in === 'list') {
        if (!isObj(value)) throw new Mistake(`"${op.at}" is an item of a list, so it can only be replaced by an object`)
        if (idOf(value) !== idOf(place.value)) throw new Mistake(`"${op.at}" can't change its id. Add a new item and remove this one`)
        place.parent[place.index] = value
        return { done, back: { op: 'set', at: op.at, value: place.value } }
      }
      if (typeof value === 'number' && isSetting(place.value)) {  // keeps its curve and modulators
        const old = place.value.value
        place.value.value = value
        return { done, back: old === undefined ? { op: 'unset', at: `${op.at}/value` } : { op: 'set', at: op.at, value: old } }
      }
      place.parent[place.key] = value
      return { done, back: place.value === undefined ? { op: 'unset', at: op.at } : { op: 'set', at: op.at, value: place.value } }
    }
    case 'unset': {
      const place = locate(project, op.at)
      if (place.in === 'list' || place.value === undefined) return nothing(op.at)
      delete place.parent[place.key]
      return { done: op, back: { op: 'set', at: op.at, value: place.value } }
    }
    case 'add': {
      const item = structuredClone(op.item)
      if (!isObj(item)) throw new Mistake('an item is an object')
      // An effect or a send can go by its type or target. Everything else gets an id.
      if (typeof item.id !== 'string') {
        const id = freeId(listAt(project, op.to), item, op.to)
        if (idOf(item) !== id) item.id = id
      }
      const at = insert(project, op.to, item, op.before)
      return { done: { ...op, item: structuredClone(item) }, back: { op: 'remove', at } }
    }
    case 'remove': {
      const place = locate(project, op.at)
      if (place.in !== 'list') throw new Mistake(`"${op.at}" is not an item of a list`)
      const before = place.parent[place.index + 1]
      place.parent.splice(place.index, 1)
      return { done: op, back: { op: 'add', to: place.list, item: place.value as Obj, ...(before === undefined ? {} : { before: idOf(before) }) } }
    }
    case 'move': {
      const place = locate(project, op.at)
      if (place.in !== 'list') throw new Mistake(`"${op.at}" is not an item of a list`)
      const next = place.parent[place.index + 1]
      place.parent.splice(place.index, 1)
      const at = insert(project, op.to, place.value as Obj, op.before)
      return { done: op, back: { op: 'move', at, to: place.list, ...(next === undefined ? {} : { before: idOf(next) }) } }
    }
  }
}

// Whether the part of the project that an operation changed is still as it left it.
export function untouched(project: Obj, op: Op): boolean {
  const at = (address: string) => { try { return locate(project, address).value } catch { return undefined } }
  switch (op.op) {
    case 'set': {
      const now = at(op.at)
      return same(typeof op.value === 'number' && isSetting(now) ? now.value : now, op.value)
    }
    case 'unset': return at(op.at) === undefined
    case 'add': return same(at(`${op.to}/${idOf(op.item)}`), op.item)
    case 'remove': return at(op.at) === undefined
    case 'move': return at(`${op.to}/${op.at.split('/').at(-1)}`) !== undefined
  }
}
