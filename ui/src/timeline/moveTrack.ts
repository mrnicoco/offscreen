// Moves a track into another group. Whatever names it by its address, such as a send or a follower, is told the new one.
import type { Obj, Op, Project } from '../core/types.ts'
import { fresh } from '../sound/edits.ts'
import { idOf, isObj, join, objects } from '../sound/types.ts'
import { layerAt } from './rows.ts'

const parent = (at: string) => at.slice(0, Math.max(0, at.lastIndexOf('/')))
const silent = new Set(['tracks', 'children', 'inserts', 'sends', 'bands', 'oscillators', 'modulators', 'plugins'])  // lists that an address leaves out

// Every place that holds the address of a layer.
function* names(o: Obj, at: string): Generator<{ at: string; holder: Obj; key: string; value: string }> {
  for (const [key, value] of Object.entries(o)) {
    if (typeof value === 'string' && ((key === 'to' && at) || key === 'listen_to' || key === 'address' || (key === 'track' && o.type === 'follow'))) yield { at: join(at, key), holder: o, key, value }
    if (Array.isArray(value) && key !== 'notes' && key !== 'curve') for (const x of objects(value)) yield* names(x, join(silent.has(key) ? at : join(at, key), idOf(x)))
    else if (isObj(value)) yield* names(value, join(at, key))
  }
}

export function moveTrack(project: Project, at: string, into: string, before?: string): { ops: Op[]; at: string } | undefined {
  const list = into ? layerAt(project, into)?.children ?? [] : project.tracks, id = at.slice(at.lastIndexOf('/') + 1), place = before === undefined ? {} : { before }, to = into ? `${into}/children` : 'tracks'
  if (into === at || into.startsWith(`${at}/`)) return undefined
  if (into === parent(at)) return { ops: [{ op: 'move', at, to, ...place }], at }
  const next = fresh([...list.map(l => l.id), 'master', 'source', 'level_db', 'pan', 'start'], id), now = join(into, next)
  const told = (address: string) => (address === at ? now : address.startsWith(`${at}/`) ? now + address.slice(at.length) : undefined)
  const item = structuredClone(layerAt(project, at)) as unknown as Obj
  item.id = next
  for (const n of names(item, 'inside')) { const name = told(n.value); if (name) n.holder[n.key] = name }
  const ops: Op[] = [{ op: 'remove', at }, { op: 'add', to, item, ...place }]
  for (const n of names(project as unknown as Obj, '')) if (n.at !== at && !n.at.startsWith(`${at}/`)) { const name = told(n.value); if (name) ops.push({ op: 'set', at: n.at, value: name }) }
  return { ops, at: now }
}
