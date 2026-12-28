export { same as isDeepStrictEqual } from '../../../server/src/address.ts'

// A new version of a value that keeps every part of the old one that did not change, so that React can skip those parts.
export function share<T>(old: unknown, now: T): T {
  if (Object.is(old, now)) return now
  if (typeof old !== 'object' || typeof now !== 'object' || old === null || now === null || Array.isArray(old) !== Array.isArray(now)) return now
  if (Array.isArray(now)) {
    const before = old as unknown[], byId = new Map(before.map(x => [idOf(x), x]))
    const out = now.map((x, i) => share((idOf(x) !== undefined && byId.get(idOf(x))) || before[i], x))
    return (out.length === before.length && out.every((x, i) => x === before[i]) ? old : out) as T
  }
  const before = old as Record<string, unknown>, out: Record<string, unknown> = {}
  let same = Object.keys(before).length === Object.keys(now).length
  for (const [k, v] of Object.entries(now)) {
    out[k] = share(before[k], v)
    if (!Object.hasOwn(before, k) || out[k] !== before[k]) same = false
  }
  return (same ? old : out) as T
}
const idOf = (x: unknown) => (typeof x === 'object' && x !== null && 'id' in x ? x.id : undefined)
