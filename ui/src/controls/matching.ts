import type { State } from '../core/studio.ts'

export type MenuItem =
  | { label: string; run: () => void; hint?: string; checked?: boolean; disabled?: boolean }
  | { title: string; live?: (s: State) => string }  // `live` keeps the title up to date while the menu is open
  | '-'

// The entries with every typed word in their label or hint, below their titles.
export function matching(items: MenuItem[], text: string): MenuItem[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return items
  const out: MenuItem[] = []
  let title: { title: string } | undefined, said = false  // whether the title already stands above something that was found
  for (const i of items) {
    if (i === '-') continue
    if ('title' in i) { title = i; said = false; continue }
    const all = `${i.label} ${i.hint ?? ''} ${title?.title ?? ''}`.toLowerCase()
    if (!words.every(w => all.includes(w))) continue
    if (title && !said) out.push(title)
    said = true
    out.push(i)
  }
  return out
}
