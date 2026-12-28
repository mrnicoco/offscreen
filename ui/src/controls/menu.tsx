// One menu for the whole studio. `openMenu(event.currentTarget, [...])` works from any handler.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { State } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { matching, type MenuItem } from './matching.ts'
export type { MenuItem }

type Place = Element | { x: number; y: number }
type Open = { place: Place; items: MenuItem[]; name: string; focus: Element | null }

let now: Open | null = null
const listeners = new Set<() => void>()
const set = (next: Open | null) => { now = next; for (const l of listeners) l() }

export function openMenu(place: Place, items: MenuItem[], name = 'Menu') {
  set({ place, items, name, focus: document.activeElement })
}
export function closeMenu() {
  const focus = now?.focus
  set(null)
  if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true })
}

export function MenuHost() {
  const open = useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => now)
  return open && <Menu key={open.items.length + open.name} {...open} />
}

const long = 24  // a longer menu gets a field to search in

function Title({ title, live }: { title: string; live?: (s: State) => string }) { return <h3>{useStudio(s => live?.(s) ?? title)}</h3> }

function Menu({ place, items: all, name }: Open) {
  const box = useRef<HTMLDivElement>(null), [text, setText] = useState(''), items = matching(all, text)
  useLayoutEffect(() => {
    const menu = box.current!, r = place instanceof Element ? place.getBoundingClientRect() : new DOMRect(place.x, place.y, 0, 0)
    const { width, height } = menu.getBoundingClientRect()
    const below = r.bottom + 4 + height <= innerHeight - 8 || r.top < height + 12
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`
    const top = Math.max(8, Math.min(below ? r.bottom + 4 : r.top - height - 4, innerHeight - height - 8))
    // A menu above its button stays next to it when a search makes it shorter.
    if (below) menu.style.top = `${top}px`; else menu.style.bottom = `${innerHeight - top - height}px`
    ;(menu.querySelector<HTMLElement>('input') ?? menu.querySelector<HTMLElement>('[aria-checked=true]') ?? menu.querySelector<HTMLElement>('button:not(:disabled)') ?? menu).focus()
  }, [place])
  useEffect(() => {
    const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) closeMenu() }
    addEventListener('pointerdown', outside, true)
    addEventListener('wheel', outside, { capture: true, passive: true })
    addEventListener('resize', closeMenu)
    return () => { removeEventListener('pointerdown', outside, true); removeEventListener('wheel', outside, true); removeEventListener('resize', closeMenu) }
  }, [])
  const keys = (e: React.KeyboardEvent) => {
    const all = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')], i = all.indexOf(document.activeElement as HTMLElement)
    const go = (n: number) => all[(n + all.length) % all.length]?.focus()
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(all.length - 1)
    else if (e.key === 'Escape' || e.key === 'Tab') closeMenu()
    else if (e.target instanceof HTMLInputElement) { if (e.key !== 'Enter') return; all[0]?.click() }
    else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey) {
      const starts = (b?: HTMLElement) => b?.dataset.label?.toLowerCase().startsWith(e.key.toLowerCase())
      for (let n = 1; n <= all.length; ++n) if (starts(all[(i + n) % all.length])) { go(i + n); break }
    } else return
    e.preventDefault(); e.stopPropagation()
  }
  const checks = items.some(i => i !== '-' && 'checked' in i)
  return (
    <div ref={box} className="menu" role="menu" aria-label={name} tabIndex={-1} onKeyDown={keys}>
      {all.length > long && <input className="find" value={text} placeholder="Search" aria-label={`Search in ${name}`} onChange={e => setText(e.target.value)} />}
      {!items.length && <h3>Nothing has this name</h3>}
      {items.map((item, i) => item === '-' ? <hr key={i} /> : 'title' in item ? <Title key={i} {...item} /> : (
        <button key={i} role={checks ? 'menuitemradio' : 'menuitem'} aria-checked={checks ? !!item.checked : undefined} data-label={item.label} disabled={item.disabled}
          onPointerEnter={e => { if (all.length <= long) e.currentTarget.focus() }} onClick={() => { closeMenu(); item.run() }}>
          {checks && <span className="check">{item.checked ? '✓' : ''}</span>}
          <span>{item.label}</span>{item.hint && <span className="hint">{item.hint}</span>}
        </button>
      ))}
    </div>
  )
}
