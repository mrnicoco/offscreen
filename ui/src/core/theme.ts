// Light or dark. "auto" follows the computer, and the choice stays in this browser.
import { keep, kept } from './keep.ts'
import { Store } from './store.ts'

export type Choice = 'auto' | 'light' | 'dark'
export type Theme = 'light' | 'dark'
export const choices: { choice: Choice; name: string }[] = [{ choice: 'auto', name: 'Like the computer' }, { choice: 'light', name: 'Light' }, { choice: 'dark', name: 'Dark' }]

const dark = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
const shown = (choice: Choice): Theme => (choice === 'auto' ? (dark?.matches ? 'dark' : 'light') : choice)
const first = choices.find(c => c.choice === kept('theme', 'auto'))?.choice ?? 'auto'
export const look = new Store<{ choice: Choice; theme: Theme }>({ choice: first, theme: shown(first) })

export function setTheme(choice: Choice) { keep('theme', choice); apply(choice) }
function apply(choice: Choice) {
  const theme = shown(choice)
  document.documentElement.dataset.theme = theme  // before the panels draw, because they read their colours from the page
  look.set({ choice, theme })
}
export function startTheme() {
  apply(look.state.choice)
  dark?.addEventListener('change', () => apply(look.state.choice))
}
