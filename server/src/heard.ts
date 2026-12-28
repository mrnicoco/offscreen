// What one person hears: the project, with the knob they are turning and the parts they chose to hear alone.
// The server and the browser both use this file.
import { apply, idOf, isObj, type Json, locate, type Obj, type Op, same } from './address.ts'

export type Only = { solo?: string[]; mute?: string[] }  // layers, clips such as "boom/clips/first", and placements

export function heard(project: Obj, tried: Op[], only: Only): Obj {
  if (!tried.length && !only.solo?.length && !only.mute?.length) return project
  const out = structuredClone(project)
  for (const op of tried) apply(out, op)
  const place = (address: string) => { try { return locate(out, address) } catch { return undefined } }  // it may be gone by now
  for (const address of only.mute ?? []) {
    const value = place(address)?.value
    if (isObj(value)) value.mute = true
  }
  const chosen = new Map<Json[], Set<Json>>()
  for (const address of only.solo ?? []) {
    const found = place(address)
    if (!found || !isObj(found.value)) continue
    const inside = found.in === 'list' && /^(.+?)(\/source)?\/(clips|placements)$/.exec(found.list)
    if (!inside) { found.value.solo = true; continue }
    const layer = place(inside[1])?.value
    if (isObj(layer)) layer.solo = true
    const list = found.parent as Json[]
    chosen.set(list, (chosen.get(list) ?? new Set()).add(found.value))
  }
  for (const [list, kept] of chosen) for (const item of list) if (isObj(item) && !kept.has(item)) item.mute = true
  return out
}

// The settings to glide from one version of a project to another, or nothing if more than numbers changed.
export function glides(old: Obj, now: Obj): { path: string; value: number }[] | undefined {
  const out: { path: string; value: number }[] = []
  const compare = (a: Json, b: Json, at: string): boolean => {
    if (typeof a === 'number' && typeof b === 'number') {
      if (a !== b) out.push({ path: at.replace(/\/value$/, ''), value: b })
      return true
    }
    if (Array.isArray(a) && Array.isArray(b))
      return same(a, b) || (a.length === b.length && a.every((x, i) => idOf(x) !== undefined && idOf(x) === idOf(b[i]) && compare(x, b[i], at.replace(/(^|\/)[^/]*$/, '') + (at.includes('/') ? '/' : '') + idOf(x))))
    if (!isObj(a) || !isObj(b)) return a === b
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && compare(a[k], b[k], at ? `${at}/${k}` : k))
  }
  const plain = ({ history, comments, markers, ...rest }: Obj) => rest  // these make no sound
  return compare(plain(old), plain(now), '') ? out : undefined
}
