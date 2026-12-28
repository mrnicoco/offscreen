// The program for the studio PC, which this site offers for download. The deployment puts the newest one there.
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'

export const program = new Store<{ latest: string | null }>({ latest: null })  // its version: "2026-12-28 845ef69"
const isVersion = /^\d{4}-\d\d-\d\d [0-9a-f]{7,40}$/

export async function lookForProgram(): Promise<void> {
  const text = await fetch('/program/version.txt', { cache: 'no-cache' }).then(r => (r.ok ? r.text() : ''), () => '')
  if (isVersion.test(text.trim())) program.set({ latest: text.trim() })
}

// Whether the PC should get the latest. A program from before versions says "", and one that somebody built is left alone.
export function isOlder(has: string | null, latest: string | null): boolean {
  if (has === null || !latest || has === latest) return false
  return has === '' || (isVersion.test(has) && has.slice(0, 10) <= latest.slice(0, 10))
}

export async function getProgram(): Promise<void> {
  await lookForProgram()
  const a = Object.assign(document.createElement('a'), program.state.latest ? { href: '/program/offscreen-plugins-setup.exe', download: 'offscreen-plugins-setup.exe' }
    : { href: 'https://github.com/mrnicoco/offscreen/releases/download/plugin-program/offscreen-plugins-setup.exe' })  // a server of one's own may not have it
  document.body.append(a); a.click(); a.remove()
  studio.tell('Start it on the studio PC. It replaces the old program, and keeps the login and the plugins.')
}
