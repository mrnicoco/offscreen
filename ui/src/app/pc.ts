// What the marker in the top bar says about the studio PC, which plays the plugins.
import type { State } from '../core/studio.ts'

type Known = Pick<State, 'connection' | 'computer' | 'searching' | 'scan' | 'bakes' | 'baking'>
export type Standing = { is: 'unknown' | 'off' | 'on' | 'busy'; says: string; more?: string; share?: number }

export function standingOf({ connection, computer, searching, scan, bakes, baking }: Known): Standing {
  // Without the server nobody knows, and the last answer may be wrong by now.
  if (connection !== 'open' || computer === null) return { is: 'unknown', says: 'Studio PC' }
  const waits = bakes.filter(b => b.state !== 'ready')
  if (!computer) return { is: 'off', says: 'Studio PC not connected', ...(waits.length ? { more: waits.length === 1 ? '1 sound waits' : `${waits.length} sounds wait` } : {}) }
  if (searching) return { is: 'busy', says: scan?.of ? `Checking plugin ${Math.min(scan.done + 1, scan.of)} of ${scan.of}` : 'Searching for plugins', ...(scan?.of ? { share: scan.done / scan.of } : {}) }
  const shares = waits.flatMap(b => (b.key in baking ? [baking[b.key]!] : []))
  if (shares.length) return { is: 'busy', says: waits.length > 1 ? `Studio PC records ${waits.length} sounds` : 'Studio PC records', share: shares.reduce((a, b) => a + b, 0) / waits.length }
  return { is: 'on', says: 'Studio PC connected' }
}
