// How the history names what was changed, such as "Threshold of Compressor in Body".
import type { Found } from './address.ts'

const lower = (name: string) => (/^[A-Z][A-Z]/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1))
export function wordsOf(found: Found): string {
  const layer = found.trail.filter(s => s.kind === 'layer').at(-1), inner = found.trail.filter(s => s.kind !== 'layer').reverse()
  const [first, ...rest] = inner.map(s => s.name)
  const what = [first, ...rest.map(lower)].filter(Boolean).join(' of ')
  return what ? `${what} in ${layer?.name ?? ''}` : (layer?.name ?? '')
}
