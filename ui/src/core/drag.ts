// Dragging, in two ways: `pull` follows the mouse for a knob, a clip or a note, and `startDrag` carries
// something from one panel to another, such as a pattern to the timeline or a modulator to a knob.

type Point = { clientX: number; clientY: number }
export type Pull = {
  move?(dx: number, dy: number, event: PointerEvent): void
  end(moved: boolean, event: PointerEvent): void
  cancel?(): void  // Escape, or the browser took the pointer away
}

// Follows the pointer from a pointerdown until it is let go. Movements under 3 pixels are a click.
export function pull(down: { clientX: number; clientY: number; pointerId: number; preventDefault(): void }, how: Pull) {
  const stop = new AbortController(), o = { signal: stop.signal, capture: true }
  let moved = false
  const mine = (e: PointerEvent) => e.pointerId === down.pointerId
  const cancel = () => { stop.abort(); how.cancel?.() }
  addEventListener('pointermove', e => {
    if (!mine(e)) return
    const dx = e.clientX - down.clientX, dy = e.clientY - down.clientY
    moved ||= Math.hypot(dx, dy) >= 3
    if (moved) how.move?.(dx, dy, e)
  }, o)
  addEventListener('pointerup', e => { if (mine(e)) { stop.abort(); how.end(moved, e) } }, o)
  addEventListener('pointercancel', e => { if (mine(e)) cancel() }, o)
  addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() } }, o)
}

export type Carried =
  | { kind: 'pattern'; id: string }
  | { kind: 'modulator'; type: string; settings: Record<string, unknown> }
  | { kind: 'signal'; id: string }
  | { kind: 'effect'; at: string }

export type Drop = {
  accepts(what: Carried): boolean
  over?(what: Carried, at: PointerEvent): string | void  // what will happen, shown beside the mouse
  leave?(): void
  drop(what: Carried, at: PointerEvent): void
}

const targets = new Map<Element, Drop>()
export function addDrop(element: Element, drop: Drop): () => void {
  targets.set(element, drop)
  return () => { if (targets.get(element) === drop) targets.delete(element) }
}
function under(e: Point, what: Carried): [Element, Drop] | undefined {
  for (let el = document.elementFromPoint(e.clientX, e.clientY); el; el = el.parentElement) {
    const target = targets.get(el)
    if (target?.accepts(what)) return [el, target]
  }
}

// `click` is called when the mouse did not move.
export function startDrag(down: Parameters<typeof pull>[0], what: Carried, { label, click }: { label: string; click?: () => void }) {
  let here: [Element, Drop] | undefined, tag: HTMLElement | undefined
  const leave = () => { here?.[0].removeAttribute('data-over'); here?.[1].leave?.(); here = undefined }
  const end = () => { leave(); tag?.remove(); document.documentElement.removeAttribute('data-carrying') }
  pull(down, {
    move(_dx, _dy, e) {
      if (!tag) {
        tag = Object.assign(document.createElement('div'), { className: 'carried' })
        document.body.append(tag)
        document.documentElement.dataset.carrying = what.kind  // panels can show where it fits
      }
      const next = under(e, what)
      if (next?.[0] !== here?.[0]) { leave(); here = next; here?.[0].setAttribute('data-over', '') }
      tag.textContent = here?.[1].over?.(what, e) ?? label
      tag.style.translate = `${e.clientX + 14}px ${e.clientY + 14}px`
    },
    end(moved, e) {
      const target = moved ? under(e, what)?.[1] : undefined
      end()
      if (target) target.drop(what, e); else if (!moved) click?.()
    },
    cancel: end,
  })
}
