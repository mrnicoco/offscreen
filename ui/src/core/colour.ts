// The colours of tracks. A project keeps one colour for a track, and the studio makes from it what each theme needs:
// a pastel under dark notes and waves, and a solid for stripes and single notes. So any colour stays easy to read.
import { look, type Theme } from './theme.ts'

export const families = { score: '#5570f0', sound: '#ff6a45', dialogue: '#1f9d63', bus: '#8a8a86' }
export const palette = [
  { name: 'Blue', colour: families.score }, { name: 'Coral', colour: families.sound }, { name: 'Green', colour: families.dialogue }, { name: 'Teal', colour: '#0f8f9c' },
  { name: 'Violet', colour: '#8a5cf0' }, { name: 'Pink', colour: '#d6499a' }, { name: 'Sand', colour: '#b98a3e' }, { name: 'Grey', colour: families.bus },
]
// Yellow is what is chosen, in both themes, and what lies on a clip is dark, in both themes.
export const chosenColour = '#ffd400', onClip = '#17171a'

// What the groups of a new project had before, so that older projects show their families too.
const before: Record<string, string> = { '#2457d6': families.sound, '#54647c': families.score, '#7a5c28': families.dialogue, '#84888f': families.bus }
export const current = (hex: string) => before[hex.toLowerCase()] ?? hex

// Chroma and hue in OKLCH, where the same lightness looks equally light in every hue.
export function hueOf(hex: string): [chroma: number, hue: number] {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hueOf(families.bus)
  const [r, g, b] = [1, 3, 5].map(i => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [Math.hypot(x, y), (Math.atan2(y, x) * 180 / Math.PI + 360) % 360]
}

const made = new Map<string, string>()
function toned(hex: string, lightness: number, most: number): string {
  const key = `${hex} ${lightness}`
  if (!made.has(key)) { const [chroma, hue] = hueOf(current(hex)); made.set(key, `oklch(${lightness} ${Math.min(chroma, most).toFixed(3)} ${hue.toFixed(1)})`) }
  return made.get(key)!
}
export const pastel = (hex: string, back = false, theme: Theme = look.state.theme) => (theme === 'dark' ? toned(hex, back ? 0.62 : 0.74, 0.1) : toned(hex, back ? 0.92 : 0.85, back ? 0.05 : 0.085))
export const solid = (hex: string, theme: Theme = look.state.theme) => (theme === 'dark' ? toned(hex, 0.72, 0.14) : toned(hex, 0.62, 0.17))
