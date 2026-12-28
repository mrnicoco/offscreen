// How a plugin writes the values of a setting. It gives a few of them, evenly spaced from the lowest to the highest,
// and those between them follow the same line, if there is one.
type Line = { numbers: number[]; unit: string; ratio: boolean; digits: number }

const seen = new WeakMap<string[], Line | null>()
function numberOf(text: string): { value: number; unit: string; digits: number } | undefined {
  const m = /^\s*([-−+]?\d*[.,]?\d+)\s*(.*?)\s*$/.exec(text)
  if (!m) return undefined
  const value = Number(m[1]!.replace('−', '-').replace(',', '.')), digits = /[.,](\d+)$/.exec(m[1]!)?.[1]!.length ?? 0
  return /^k(hz)?$/i.test(m[2]!) ? { value: value * 1000, unit: 'Hz', digits: 0 } : m[2] === 's' ? { value: value * 1000, unit: 'ms', digits } : { value, unit: m[2]!, digits }
}
function lineOf(reads: string[]): Line | null {
  if (seen.has(reads)) return seen.get(reads)!
  const all = reads.map(numberOf), numbers = all.map(n => n?.value ?? NaN), last = numbers.length - 1, [a, b] = [numbers[0]!, numbers[last]!]
  const close = (x: number, y: number) => Math.abs(x - y) <= Math.max(0.02 * Math.abs(b - a), 1e-9)
  const units = new Set(all.map(n => n?.unit)), fits = last > 1 && units.size === 1 && !numbers.some(Number.isNaN) && a !== b
  const even = fits && numbers.every((n, i) => close(n, a + (b - a) * i / last))
  const ratio = fits && !even && a > 0 && b > 0 && numbers.every((n, i) => Math.abs(Math.log(n / (a * (b / a) ** (i / last)))) < 0.05)
  const line = even || ratio ? { numbers, unit: all[0]!.unit, ratio, digits: Math.min(2, Math.max(...all.map(n => n!.digits))) } : null
  seen.set(reads, line)
  return line
}

const write = ({ unit, digits }: Line, x: number) => {
  const n = (y: number, d: number) => y.toFixed(d).replace(/^-(?=0*\.?0*$)/, '').replace('-', '−')
  if (unit === 'Hz') return x >= 1000 ? `${n(x / 1000, 2)} kHz` : `${n(x, x < 100 ? 1 : 0)} Hz`
  if (unit === 'ms') return x >= 1000 ? `${n(x / 1000, 2)} s` : `${n(x, x < 100 ? 1 : 0)} ms`
  return `${n(x, digits)}${unit ? ` ${unit}` : ''}`
}

// The value from 0 to 1 in the words of the plugin, if it can be told.
export function readAs(reads: string[], steps: number | undefined, value: number): string | undefined {
  const last = reads.length - 1
  if (steps && steps === last) return reads[Math.round(value * last)]
  const line = lineOf(reads), at = value * last
  if (!line) return Math.abs(at - Math.round(at)) < 1e-6 ? reads[Math.round(at)] : undefined
  const [a, b] = [line.numbers[0]!, line.numbers[last]!]
  return write(line, line.ratio ? a * (b / a) ** value : a + (b - a) * value)
}

// The other way, for what somebody types.
export function typedAs(reads: string[], steps: number | undefined, text: string): number | undefined {
  const last = reads.length - 1, same = reads.findIndex(r => r.toLowerCase() === text.trim().toLowerCase())
  if (same >= 0) return same / last
  const line = steps && steps === last ? null : lineOf(reads), n = numberOf(text)
  if (!line || !n || (n.unit === '%' && line.unit !== '%')) return undefined
  const [a, b] = [line.numbers[0]!, line.numbers[last]!]
  const at = line.ratio ? (n.value > 0 ? Math.log(n.value / a) / Math.log(b / a) : 0) : (n.value - a) / (b - a)
  return Math.min(1, Math.max(0, at))
}
