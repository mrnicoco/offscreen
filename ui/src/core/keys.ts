// Shortcuts. A key acts on the panel under the mouse first, and then on the whole studio.
//
// A name is made of the modifiers in this order, and the key: "mod+shift+z", "alt+ArrowUp", "Delete", "k", "Space".
// "mod" is Command on a Mac and Control elsewhere.
export type Shortcut = { does: string; run: (event: KeyboardEvent) => void | false; up?: () => void }  // false: not for me, ask the next one
export type Shortcuts = Record<string, Shortcut>

const mac = typeof navigator !== 'undefined' && /Mac|iP/.test(navigator.platform)
const scopes = new Map<Element | null, Shortcuts[]>()
const held = new Map<string, () => void>()
let pointed: Element | null = null, x = 0, y = 0

// The element under the mouse. A click can remove it, and then the one behind it counts.
export const pointedElement = () => (pointed?.isConnected === false ? (pointed = document.elementFromPoint(x, y)) : pointed)

export function nameOfKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): string {
  // With Alt, a Mac types another character, so the place of the key counts.
  const letter = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1]?.toLowerCase()
  const key = e.key === ' ' ? 'Space' : e.key === 'Backspace' ? 'Delete' : e.altKey && letter ? letter : e.key.length === 1 ? e.key.toLowerCase() : e.key
  const shift = e.shiftKey && (key.length > 1 || /[a-z0-9]/.test(key))
  return `${(mac ? e.metaKey : e.ctrlKey) ? 'mod+' : ''}${e.altKey ? 'alt+' : ''}${shift ? 'shift+' : ''}${key}`
}

// How a shortcut is shown to people.
export const written = (name: string) => name.split(/\+(?!$)/).map(part => ({
  mod: mac ? '⌘' : 'Ctrl', alt: mac ? '⌥' : 'Alt', shift: '⇧', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '↵', Escape: 'Esc',
}[part] ?? (part.length === 1 ? part.toUpperCase() : part))).join(mac ? '' : ' ')

export function addShortcuts(scope: Element | null, shortcuts: Shortcuts): () => void {
  const all = scopes.get(scope) ?? []
  scopes.set(scope, [...all, shortcuts])
  return () => {
    const rest = scopes.get(scope)!.filter(s => s !== shortcuts)
    if (rest.length) scopes.set(scope, rest); else scopes.delete(scope)
  }
}

// What the keys do where the mouse is, the nearest panel first.
export function shortcutsHere(): Shortcuts[] {
  const out: Shortcuts[] = []
  for (let e = pointedElement(); e; e = e.parentElement) out.push(...(scopes.get(e) ?? []).toReversed())
  return [...out, ...(scopes.get(null) ?? []).toReversed()]
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches('textarea, select, input:not([type=range], [type=checkbox], [type=radio], [type=button])'))

export function startKeys(): () => void {
  const stop = new AbortController(), { signal } = stop
  const point = (e: PointerEvent) => { pointed = e.target instanceof Element ? e.target : null; x = e.clientX; y = e.clientY }
  addEventListener('pointermove', point, { signal, capture: true, passive: true })
  addEventListener('pointerdown', point, { signal, capture: true, passive: true })
  addEventListener('keydown', e => {
    if (isTyping(e.target) || e.defaultPrevented) return
    if (e.target instanceof Element && e.target.closest('[role=menu], dialog')) return
    const name = nameOfKey(e)
    // Enter and Space press the button that has the focus.
    if (name === 'Enter' && e.target instanceof Element && e.target.closest('button, a')) return
    for (const shortcuts of shortcutsHere()) {
      const s = shortcuts[name]
      if (!s) continue
      if (e.repeat && s.up) { e.preventDefault(); return }
      if (s.run(e) === false) continue
      e.preventDefault()
      if (s.up) { held.get(e.code)?.(); held.set(e.code, s.up) }
      return
    }
  }, { signal })
  addEventListener('keyup', e => { held.get(e.code)?.(); held.delete(e.code); if (e.code === 'Space' && e.target instanceof HTMLButtonElement) e.preventDefault() }, { signal })
  addEventListener('blur', () => { for (const up of held.values()) up(); held.clear() }, { signal })
  return () => stop.abort()
}
