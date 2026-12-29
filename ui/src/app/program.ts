// The program for the studio PC, which this site offers for download. The deployment puts the newest one there.
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import type { Update } from '../core/types.ts'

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

// What the menu says about a newer program, and whether it can be had with one click there.
export function renewal(has: string | null, latest: string | null, update: Update | null): { says?: string; ask?: true } {
  if (update?.state === 'loading') return { says: 'The PC is getting the new program' }
  if (update?.state === 'installing') return { says: 'The PC is installing the new program' }
  if (update?.state === 'ready') return { says: 'A new program is ready. The PC installs it when nothing plays', ask: true }
  if (update?.state === 'failed') return { says: 'The new program did not start on the PC, so the one before is back', ask: true }
  return isOlder(has, latest) ? { says: 'This PC has an older program', ...(update ? { ask: true } : {}) } : {}
}

export async function getProgram(): Promise<void> {
  await lookForProgram()
  const a = Object.assign(document.createElement('a'), program.state.latest ? { href: '/program/offscreen-plugins-setup.exe', download: 'offscreen-plugins-setup.exe' }
    : { href: 'https://github.com/mrnicoco/offscreen/releases/download/plugin-program/offscreen-plugins-setup.exe' })  // a server of one's own may not have it
  document.body.append(a); a.click(); a.remove()
  studio.tell('Start it on the studio PC. It replaces the old program, and keeps the login and the plugins.')
}
