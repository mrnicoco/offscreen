// Notes as Claude writes them: a line for each voice, such as "A3:1 D4:2.5@.8 r:.5 | [D4 F4 A4]:4".
import { isObj, type Json, Mistake, type Obj } from './address.ts'

const steps: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }, names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const near = (a: number, b: number) => Math.abs(a - b) < 1e-3
const round = (x: number) => Math.round(x * 1e4) / 1e4

export function pitchOf(name: string, pads: Record<string, number> = {}): number | undefined {
  if (Object.hasOwn(pads, name)) return pads[name]
  const [, letter, sign, octave] = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(name) ?? []
  const pitch = letter ? 12 * (Number(octave) + 1) + steps[letter.toUpperCase()] + (sign === '#' ? 1 : sign === 'b' ? -1 : 0) : /^\d+(\.\d+)?$/.test(name) ? Number(name) : NaN
  return pitch >= 0 && pitch <= 127 ? pitch : undefined
}

function lengthOf(text: string): number {  // "1.5", ".5" or "1/3"
  const [, a, b] = /^(\d+|\d*\.\d+)(?:\/(\d+))?$/.exec(text) ?? []
  return a ? Number(a) / Number(b ?? 1) : NaN
}

// The length of a bar in beats, from the first time signature of the project.
export function barOf(signatures: Json | undefined): number {
  const first = Array.isArray(signatures) ? signatures[0] : undefined
  return isObj(first) ? Number(first.beats ?? 4) * 4 / Number(first.unit ?? 4) : 4
}

// `bar` is the length of a bar in beats. A "|" must stand at the end of one, which finds most mistakes in counting.
export function readNotes(voices: string[], bar: number, pads: Record<string, number> = {}): { notes: Obj[]; beats: number } {
  const notes: Obj[] = []
  let longest = 0
  voices.forEach((voice, v) => {
    let beat = 0, length = 1, velocity = 0.8
    const wrong = (what: string): never => { throw new Mistake(`voice ${v + 1}, at beat ${round(beat)}: ${what}`) }
    const words = voice.match(/\[[^\]]*\]\S*|\S+/g) ?? []
    for (const word of words) {
      if (word === '|') {
        const over = beat % bar
        if (!near(over, 0) && !near(over, bar)) wrong(`"|" is not at the end of a bar of ${bar} beats. This bar has ${round(over)}`)
        beat = Math.round(beat / bar) * bar  // thirds add up again
        continue
      }
      const [, what, long, hard] = /^(\[[^\]]*\]|[^\s:@[\]]+)(?::([^@]+))?(?:@(.+))?$/.exec(word) ?? wrong(`"${word}" is not a note. Write "D4:1.5@.8", "[D4 F4]:2" or "r:1"`)
      if (long !== undefined) { length = lengthOf(long); if (!(length > 0 && length < Infinity)) wrong(`"${long}" is not a length in beats, such as "1.5" or "1/3"`) }
      if (hard !== undefined) { velocity = Number(hard); if (!(velocity > 0 && velocity <= 1)) wrong(`"${hard}" is not a velocity above 0 and up to 1`) }
      if (what !== 'r') {
        const chord = what.startsWith('[') ? what.slice(1, -1).trim().split(/\s+/).filter(Boolean) : [what]
        if (!chord.length) wrong('"[]" holds no note')
        for (const name of chord) notes.push({ beat: round(beat), beats: round(length), pitch: pitchOf(name, pads) ?? wrong(`"${name}" is not a pitch. Write "C#4", "Bb2" or a MIDI note from 0 to 127${Object.keys(pads).length ? `, or a pad: ${Object.keys(pads).join(', ')}` : ''}`), velocity })
      }
      beat += length
    }
    longest = Math.max(longest, beat)
  })
  notes.sort((a, b) => Number(a.beat) - Number(b.beat) || Number(a.pitch) - Number(b.pitch))
  return { notes, beats: round(longest) }
}

// The same the other way round. Notes that overlap go to different voices.
export function writeNotes(notes: Json[], bar: number, pads: Record<string, number> = {}): string[] {
  const padOf = new Map(Object.entries(pads).map(([name, key]) => [key, name]))
  const nameOf = (p: Json) => typeof p === 'string' ? p : padOf.get(Number(p)) ?? (Number.isInteger(p) ? `${names[Number(p) % 12]}${Math.floor(Number(p) / 12) - 1}` : String(p))
  type Chord = { beat: number; beats: number; velocity: number; names: string[] }
  const chords: Chord[] = []
  for (const n of notes.filter(isObj).sort((a, b) => Number(a.beat) - Number(b.beat))) {
    const note = { beat: Number(n.beat), beats: Number(n.beats ?? 1), velocity: Number(n.velocity ?? 0.8) }
    const same = chords.findLast(c => near(c.beat, note.beat) && near(c.beats, note.beats) && near(c.velocity, note.velocity))
    if (same) same.names.push(nameOf(n.pitch)); else chords.push({ ...note, names: [nameOf(n.pitch)] })
  }
  const voices: { text: string[]; end: number; beats: number; velocity: number }[] = []
  const number = (x: number) => String(round(x)).replace(/^0\./, '.')
  for (const c of chords) {
    let v = voices.find(v => v.end <= c.beat + 1e-3)
    if (!v) voices.push(v = { text: [], end: 0, beats: 1, velocity: 0.8 })
    const say = (what: string, beats: number, velocity?: number) => {
      const hard = velocity !== undefined && !near(velocity, v.velocity) ? `@${number(velocity)}` : ''
      v.text.push(`${what}${near(beats, v.beats) ? '' : `:${number(beats)}`}${hard}`)
      v.beats = beats; v.velocity = velocity ?? v.velocity; v.end += beats
      if (near(v.end % bar, 0) || near(v.end % bar, bar)) v.text.push('|')
    }
    while (c.beat - v.end > 1e-3) say('r', Math.min(c.beat - v.end, bar - v.end % bar > 1e-3 ? bar - v.end % bar : bar))
    say(c.names.length > 1 ? `[${c.names.join(' ')}]` : c.names[0], c.beats, c.velocity)
  }
  return voices.map(v => v.text.join(' '))
}
