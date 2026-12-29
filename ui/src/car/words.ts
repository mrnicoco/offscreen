// The fixed commands of the car, in French. They work without Claude and answer at once. A sentence that is not clearly one
// of them gives undefined, and goes to Claude.
import { type Layer, nameOf, type Project } from '../core/types.ts'

export type Command =
  | { do: 'stop' | 'compare' | 'again' | 'undo' | 'help' }
  | { do: 'version'; which: 'before' | 'after' }
  | { do: 'play'; from?: number; to?: number; solo?: string[]; mute?: string[] }
  | { do: 'level'; at: string; name: string; by: number }
  | { do: 'note'; text: string }

export type Named = { address: string; name: string }
export function tracksOf(project: Project): Named[] {
  const out: Named[] = []
  const walk = (l: Layer, outside: string) => { const address = outside + l.id; out.push({ address, name: nameOf(l) }); for (const c of l.children ?? []) walk(c, `${address}/`) }
  for (const t of project.tracks) walk(t, '')
  return out
}

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, ' ').replace(/[-_]/g, ' ').replace(/[.!?;,]+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim()
const units = ['zero', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize']
const tens: Record<string, number> = { vingt: 20, trente: 30, quarante: 40, cinquante: 50 }

// Writes numbers as digits: "vingt et une" becomes "21". "Un" and "une" alone stay, because they are mostly articles.
function digits(s: string): string {
  return s.replace(/\b(vingt|trente|quarante|cinquante)(?: et une?| (deux|trois|quatre|cinq|six|sept|huit|neuf))?\b/g, (all, ten: string, unit?: string) => String(tens[ten]! + (unit ? units.indexOf(unit) : / et une?$/.test(all) ? 1 : 0)))
    .replace(/\bdix (sept|huit|neuf)\b/g, (_, u: string) => String(10 + units.indexOf(u)))
    .replace(new RegExp(`\\b(${units.filter(u => u !== 'un').join('|')})\\b`, 'g'), u => String(units.indexOf(u)))
    .replace(/\b(\d+) et demie?\b/g, '$1.5').replace(/\b(\d+),(\d+)\b/g, '$1.$2').replace(/\b(\d+) virgule (\d+)\b/g, '$1.$2')
}

const time = String.raw`(?:\d+:\d{2}|(?:une|\d+) minutes?(?: (?:et )?\d+)?(?: secondes?)?|\d+(?:\.\d+)?(?: secondes?| s)?)`
function seconds(s: string): number {
  const clock = /^(\d+):(\d{2})$/.exec(s), minutes = /^(une|\d+) minutes?(?: (?:et )?(\d+))?/.exec(s)
  if (clock) return 60 * Number(clock[1]) + Number(clock[2])
  if (minutes) return 60 * (minutes[1] === 'une' ? 1 : Number(minutes[1])) + Number(minutes[2] ?? 0)
  return parseFloat(s)
}

// Many projects have English names, and the person says them in French. Without a last "s", as in `find`.
const english: Record<string, string> = { basse: 'bas', batterie: 'drum', 'grosse caisse': 'kick', 'caisse claire': 'snare', corde: 'string', cuivre: 'bras', nappe: 'pad', voix: 'voice', ambiance: 'ambience' }

// The one track with this name, without its article. Two with the same name are not clear.
function find(tracks: Named[], said: string): Named | undefined {
  const bare = (s: string) => plain(s).replace(/^(?:(?:la )?piste |le son )?(?:de |du |des )?(?:l |le |la |les |un |une )?/, ''), stem = (s: string) => { const one = bare(s).replace(/s\b/g, ''); return english[one] ?? one }, wanted = stem(said)
  const found = wanted ? tracks.filter(t => [t.name, t.address.split('/').at(-1)!].some(n => stem(n) === wanted)) : []
  return found.length === 1 ? found[0] : undefined
}

export function understand(said: string, tracks: Named[]): Command | undefined {
  const note = /^\s*(?:prends? (?:une )?note|ajoute une note|note)\s*(?::|,|que\b|de\b)?\s+(.+)$/i.exec(said)
  if (note) return { do: 'note', text: note[1]!.trim() }
  const s = digits(plain(said))
  if (/^(stop|arrete(?: toi| la lecture)?|pause|silence|tais toi|chut)$/.test(s)) return { do: 'stop' }
  if (/^(aide|aide moi|que peux tu faire|qu est ce que tu sais faire)$/.test(s)) return { do: 'help' }
  if (/^(annule(?: ca| tout ca| la derniere(?: modification)?)?|defais(?: ca)?|reviens en arriere)$/.test(s)) return { do: 'undo' }
  if (/^(compare(?:r)?(?: les (?:2 )?versions)?|fais(?: |-)moi comparer|avant (?:puis |et |)apres)$/.test(s)) return { do: 'compare' }
  if (/^(?:joue |ecoute |fais moi ecouter )?(?:la )?(?:version )?(avant|a|d avant|apres|b|d apres)$/.test(s) && /avant|apres|version/.test(s)) return { do: 'version', which: /avant|\ba$/.test(s) ? 'before' : 'after' }
  if (/^(encore|encore une fois|rejoue(?: le)?|reecoute|repete|recommence)$/.test(s)) return { do: 'again' }

  const level = /^(baisse|diminue|descends|monte|augmente|remonte) (.+?) (?:de|d) (une?|\d+(?:\.\d+)?) ?(?:db|decibels?)$/.exec(s)
  if (level) {
    const track = find(tracks, level[2]!), by = /^une?$/.test(level[3]!) ? 1 : Number(level[3])
    return track && by <= 24 ? { do: 'level', at: track.address, name: track.name, by: /^(baisse|diminue|descends)/.test(s) ? -by : by } : undefined
  }

  const play = /^(?:joue|lis|lance|ecoute|lecture|fais moi (?:ecouter|entendre)|fais ecouter|je veux ecouter)(?: (.*))?$/.exec(s)
  if (!play) return undefined
  let rest = ` ${play[1] ?? ''} `
  const out: Extract<Command, { do: 'play' }> = { do: 'play' }
  const range = new RegExp(` (?:de |entre )(${time}) (?:a|et) (${time}) `).exec(rest), start = new RegExp(` (?:a partir de |depuis |a )(${time}) `).exec(rest)
  if (range) {
    out.from = seconds(range[1]!); out.to = seconds(range[2]!)
    if (out.to <= out.from) return undefined
    rest = rest.replace(range[0], ' ')
  } else if (start) { out.from = seconds(start[1]!); rest = rest.replace(start[0], ' ') }
  else if (/ (?:le |du |depuis le |au )debut /.test(rest)) { out.from = 0; rest = rest.replace(/ (?:le |du |depuis le |au )debut /, ' ') }
  const without = / sans (.+?) $/.exec(rest)
  if (without) {
    const track = find(tracks, without[1]!)
    if (!track) return undefined
    out.mute = [track.address]; rest = rest.replace(without[0], ' ')
  }
  rest = rest.replace(/ (?:tout|le mix|le film|la suite|ca|le passage|l extrait) /, ' ').trim()
  const alone = rest.replace(/^(?:seulement|uniquement|juste|que) /, '').replace(/ (?:tout )?(?:seule?s?)$/, '')
  if (alone) {
    const track = find(tracks, alone)
    if (!track) return undefined
    out.solo = [track.address]
  }
  return out
}
