// The settings of a part that are a choice, a switch or a whole number.
import { useState } from 'react'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { Typed } from '../controls/Setting.tsx'
import { studio } from '../core/studio.ts'
import { type Found, layerName, type LayerRow, resolve } from './address.ts'
import { type Choice, choicesOf } from './choices.ts'
import { flip, listenTargets } from './edits.ts'
import { isObj, type Json, type Obj } from './types.ts'
import { wordsOf } from './words.ts'

export const project = () => studio.state.project as unknown as Obj
export const layerItems = (rows: LayerRow[], run: (at: string) => void, chosen?: string): MenuItem[] =>
  rows.map(r => ({ label: `${'\u2003'.repeat(r.depth)}${layerName(r.layer)}`, ...(chosen === undefined ? {} : { checked: r.at === chosen }), run: () => run(r.at) }))
export const nameAt = (at: string) => resolve(project(), studio.state.catalogue!, at)?.name ?? at

export function Choices({ found, only }: { found: Found; only?: (c: Choice) => boolean }) {
  if (!isObj(found.value)) return null
  const all = choicesOf(found.kind, found.value).filter(only ?? (() => true))
  return all.length > 0 && <div className="choices">{all.map(c => <One key={c.name} found={found} item={found.value as Obj} choice={c} />)}</div>
}

function One({ found, item, choice: c }: { found: Found; item: Obj; choice: Choice }) {
  const [typing, setTyping] = useState(false)
  const value = item[c.name], at = `${found.at}/${c.name}`
  const set = (to: Json, said: string) => studio.edit(`${c.title} of ${wordsOf(found)}: ${said}`, [{ op: 'set', at, value: to }])
  if (c.kind === 'switch') {
    const on = value === true
    return <button className="button small" aria-pressed={on} title={c.hint} onClick={() => studio.edit(`${c.title} ${on ? 'off' : 'on'} for ${wordsOf(found)}`, [flip(found.at, c.name, !on)])}>{c.title}</button>
  }
  if (c.kind === 'count') {
    const now = typeof value === 'number' ? value : c.initial, go = (n: number) => { if (n >= c.low && n <= c.high && n !== now) set(n, String(n)) }
    if (typing) return <Typed start={String(now)} label={c.title} done={text => { setTyping(false); const n = Math.round(Number(text)); if (text && Number.isFinite(n)) go(Math.min(c.high, Math.max(c.low, n))) }} />
    return <span className="group count">
      <button className="button small" aria-label={`${c.title}, one less`} disabled={now <= c.low} onClick={() => go(now - 1)}>−</button>
      <button className="button small" title="Click to type a number" onClick={() => setTyping(true)}>{c.title} {now}</button>
      <button className="button small" aria-label={`${c.title}, one more`} disabled={now >= c.high} onClick={() => go(now + 1)}>+</button>
    </span>
  }
  if (c.kind === 'layer') {
    const chosen = typeof value === 'string' ? value : ''
    return <button className="button small" aria-haspopup="menu" title={c.title} onClick={e => openMenu(e.currentTarget, [
      { title: c.title },
      ...(c.none ? [{ label: c.none, checked: !chosen, run: () => { if (chosen) studio.edit(`${c.title} of ${wordsOf(found)}: ${c.none!.toLowerCase()}`, [{ op: 'unset', at }]) } }] : []),
      ...layerItems(listenTargets(project(), found.layer), to => set(to, nameAt(to)), chosen),
    ], c.title)}>{c.title} {chosen ? nameAt(chosen) : (c.none ?? '…').toLowerCase()}</button>
  }
  const now = c.options.find(o => o.value === (value ?? c.initial))
  return <button className="button small" aria-haspopup="menu" title={c.title} aria-label={`${c.title}: ${now?.title}`}
    onClick={e => openMenu(e.currentTarget, [{ title: c.title }, ...c.options.map(o => ({ label: o.title, checked: o === now, run: () => set(o.value, o.title.toLowerCase()) }))], c.title)}>{now?.title ?? String(value)}</button>
}
