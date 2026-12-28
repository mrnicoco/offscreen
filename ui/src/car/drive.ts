// The conversation in the car. One button starts to speak, and the microphone is closed again before anything is played.
import type { Answer, Order } from '../../../engine/browser/worker.ts'
import { heard } from '../../../server/src/heard.ts'
import { Store } from '../core/store.ts'
import { baseOf, type Edit, type Op, type Project } from '../core/types.ts'
import { follow, type Link } from './link.ts'
import { loudness, matched, pause, Speaker, use, wav } from './sound.ts'
import { type Command, tracksOf, understand } from './words.ts'

export type Phase = 'off' | 'ready' | 'hearing' | 'thinking' | 'talking' | 'playing'
type Part = { from: number; to: number; solo?: string[]; mute?: string[] }
export type Turn = { said: string; answered: string }

export const view = new Store({
  phase: 'off' as Phase, id: '', name: '', online: false, said: '', answer: '', which: '' as '' | 'before' | 'after' | 'only',  // "only" has nothing to compare with
 
  part: { from: 0, to: 15 } as Part, length: 0, claude: true, turns: [] as Turn[], took: 0,  // `took` is the time to calculate the last part, in ms
})

const longest = 60
export const speaker = new Speaker()
let link: Link | undefined, engine: Worker | undefined, project: Project | undefined, edits: Edit[] = [], before: Project | undefined
let mine: number[] = []            // the edits of this drive, which "annule" takes back one by one
let turn = 0                       // grows when the person interrupts, so that what was going on stops
let pressedAt = 0
let clips: { key: string; before?: Blob; after: Blob } | undefined

// ---- The engine ----

let ref = 0
const waiting = new Map<number, { done: (sound: Float32Array) => void; failed: (e: Error) => void }>()
function startEngine(id: string) {
  engine?.terminate(); waiting.clear()
  engine = new Worker(new URL('../../../engine/browser/worker.ts', import.meta.url), { type: 'module' })
  engine.postMessage({ do: 'start', files: new URL(`/files/${id}/`, location.href).href } satisfies Order)
  const fail = (message: string) => { for (const w of waiting.values()) w.failed(new Error(message)); waiting.clear() }
  engine.onerror = () => fail('le moteur audio n’a pas démarré')
  engine.onmessage = ({ data }: MessageEvent<Answer>) => {
    if (data.ref === undefined) return fail(data.mistake!)
    const w = waiting.get(data.ref)
    waiting.delete(data.ref)
    if (data.sound) w?.done(data.sound); else w?.failed(new Error(data.mistake))
  }
}
// One version after the other, because the engine holds one project at a time.
let line: Promise<unknown> = Promise.resolve()
function calculate(version: Project, part: Part): Promise<Float32Array> {
  const job = line.then(() => new Promise<Float32Array>((done, failed) => {
    const order = (o: Order) => engine!.postMessage(o)
    waiting.set(++ref, { done, failed })
    order({ do: 'load', project: heard(version as never, [], { solo: part.solo, mute: part.mute }), headphones: false })
    order({ do: 'part', ref, from: part.from, to: part.to })
  }))
  line = job.catch(() => {})
  return job
}

async function prepare(part: Part, compare: boolean) {
  const old = compare ? before : undefined, key = JSON.stringify([part, edits.at(-1)?.n, old && 'old'])
  if (clips?.key === key) return clips
  const start = performance.now(), after = await calculate(project!, part)
  if (!old) clips = { key, after: wav(after) }
  else {
    const was = await calculate(old, part), [a, b] = matched(loudness(was), loudness(after))
    clips = { key, before: wav(was, a), after: wav(after, b) }
  }
  view.set({ took: Math.round(performance.now() - start) })
  return clips
}

// ---- Speaking and playing ----

let french: SpeechSynthesisVoice | undefined
const chooseVoice = () => { const all = speechSynthesis.getVoices().filter(v => v.lang.startsWith('fr')); french = all.find(v => /premium|enhanced|améliorée/i.test(v.name)) ?? all.find(v => v.lang === 'fr-FR') ?? all[0] }
function speak(text: string): Promise<void> {
  if (!('speechSynthesis' in window) || !text) return Promise.resolve()
  return new Promise(done => {
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'fr-FR'; if (french) u.voice = french
    const late = setTimeout(done, 2000 + 110 * text.length)  // some browsers never tell that they have finished
    u.onend = u.onerror = () => { clearTimeout(late); done() }
    speechSynthesis.speak(u)
  })
}
function hush() { ++turn; if ('speechSynthesis' in window) speechSynthesis.cancel(); speaker.stop() }

async function say(text: string, now: number) {
  if (now !== turn) return
  view.set({ answer: text, phase: 'talking' })
  await speak(text)
}
async function listen(part: Part, which: 'before' | 'after' | 'both', now: number) {
  view.set({ part })
  const ready = await prepare(part, which !== 'after' || clips?.before !== undefined)
  if (which !== 'after' && !ready.before) return say('Il n’y a pas encore de version d’avant.', now)
  for (const w of which === 'both' ? ['before', 'after'] as const : [which]) {
    if (now !== turn) return
    if (which === 'both') await say(w === 'before' ? 'Avant.' : 'Après.', now)
    if (now !== turn) return
    view.set({ phase: 'playing', which: ready.before ? w : 'only' })
    await speaker.play(w === 'before' ? ready.before! : ready.after)
  }
}

// ---- What a sentence does ----

const number = (x: number) => String(Math.abs(Math.round(x * 10) / 10)).replace('.', ',')
const within = (from: number, to: number | undefined, length: number): { from: number; to: number } => {
  const start = Math.min(from, Math.max(0, length - 1))
  return { from: start, to: Math.min(length, start + longest, to ?? start + 15) }
}

async function change(label: string, ops: Op[]) {
  const old = project!
  mine.push(await link!.edit(`En voiture : ${label}`.slice(0, 200), ops))
  before = old
}

async function obey(c: Command, now: number): Promise<string> {
  const { part, length } = view.state, plain = { from: part.from, to: part.to }
  switch (c.do) {
    case 'stop': return ''
    case 'help': { const t = 'Tu peux dire : joue de dix à vingt secondes, baisse les cuivres de deux décibels, compare, annule, ou : note que la fin est trop longue.'; await say(t, now); return t }
    case 'again': await listen(part, 'after', now); return ''
    case 'compare': await listen(part, 'both', now); return ''
    case 'version': await listen(part, c.which, now); return ''
    case 'play':
      await listen({ ...(c.from === undefined ? plain : within(c.from, c.to, length)), ...(c.solo ? { solo: c.solo } : {}), ...(c.mute ? { mute: c.mute } : {}) }, 'after', now)
      return ''
    case 'note': {
      const id = `voiture-${Date.now().toString(36)}`
      mine.push(await link!.edit(`En voiture : note ${c.text}`.slice(0, 200), [{ op: 'add', to: 'comments', item: { id, at_seconds: Number(pressedAt.toFixed(3)), text: c.text, by: 'You' } }]))
      await say('C’est noté.', now); return 'C’est noté.'
    }
    case 'undo': {
      const last = mine.at(-1)
      if (last === undefined) { const t = 'Il n’y a rien à annuler depuis le début du trajet.'; await say(t, now); return t }
      const label = edits.find(e => e.n === last)?.label.replace(/^En voiture : /, '') ?? '', old = project!
      await link!.undo(last); mine.pop(); before = old
      const t = `Annulé : ${label}.`; await say(t, now); return t
    }
    case 'level': {
      const layer = c.at.split('/').reduce<any>((o, id) => (o.children ?? o.tracks).find((l: { id: string }) => l.id === id), project), was = baseOf(layer.level_db)
      await change(`${c.name} ${c.by < 0 ? '−' : '+'}${number(c.by)} dB`, [{ op: 'set', at: `${c.at}/level_db`, value: Math.round((was + c.by) * 100) / 100 }])
      const t = `${c.name} : ${number(c.by)} décibels ${c.by < 0 ? 'de moins' : 'de plus'}.`
      await say(t, now); await listen(plain, 'both', now); return t
    }
  }
}

type Spoken = { say: string; edits: number[]; hear?: Part & { compare: boolean } }
async function ask(words: string, now: number): Promise<string> {
  const { id, part, turns } = view.state, old = project!
  const r = await fetch(`/api/projects/${id}/voice`, { method: 'POST', body: JSON.stringify({ words, at: pressedAt, from: part.from, to: part.to, turns: turns.slice(-4) }) })
  if (r.status === 501) {
    view.set({ claude: false })
    const t = 'Je ne connais pas cette commande, et Claude n’est pas encore relié. Dis « aide » pour les commandes simples.'
    await say(t, now); return t
  }
  const answer = await r.json() as Spoken & { error?: string }
  if (!r.ok) throw new Error(answer.error)
  if (answer.edits.length) { mine.push(...answer.edits); await link!.reached(answer.edits.at(-1)!); before = old }
  await say(answer.say, now)
  const { compare, from, to, solo, mute } = answer.hear ?? {}
  if (from !== undefined) await listen({ from, to: to!, ...(solo?.length ? { solo } : {}), ...(mute?.length ? { mute } : {}) }, compare && answer.edits.length ? 'both' : 'after', now)
  return answer.say
}

// Stops everything, and remembers where the person was in the film.
function interrupt() {
  const { which, part } = view.state
  pressedAt = which ? Math.min(part.to, part.from + speaker.now) : part.from
  const mic = ears
  ears = undefined; mic?.abort()
  if (mic) use('playback')
  hush()
}

// A sentence that was typed, or a button that stands for one.
export function type(words: string) { interrupt(); return told(words) }

async function told(words: string) {
  if (!project || !link) return
  const now = ++turn
  view.set({ said: words, answer: '', phase: 'thinking', which: '' })
  try {
    const command = understand(words, tracksOf(project)), answered = command ? await obey(command, now) : await ask(words, now)
    if (answered) view.set({ turns: [...view.state.turns, { said: words, answered }].slice(-20) })
  } catch (e) { await say(`Ça n’a pas marché : ${(e as Error).message}`, now) }
  if (now === turn) view.set({ phase: 'ready', which: '' })
}

// ---- The button ----

type Recogniser = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; abort(): void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null }
const Recognition = ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition) as (new () => Recogniser) | undefined
export const canHear = Recognition !== undefined
let ears: Recogniser | undefined

function hear() {
  interrupt()
  if (!Recognition) return view.set({ phase: 'ready', answer: 'Ce navigateur ne reconnaît pas la voix. Écris ta demande.' })
  const mic = ears = new Recognition()
  let words = '', trouble = ''
  mic.lang = 'fr-FR'; mic.interimResults = true; mic.continuous = false
  mic.onresult = e => { words = Array.from(e.results, r => r[0]!.transcript).join(' ').trim(); view.set({ said: words }) }
  mic.onerror = e => { trouble = e.error }
  mic.onend = async () => {
    if (ears !== mic) return
    ears = undefined
    view.set({ phase: 'thinking' })
    use('playback')
    await pause(400)  // the car needs a moment to come back to stereo
    if (words) return told(words)
    view.set({ phase: 'ready', answer: trouble === 'not-allowed' || trouble === 'service-not-allowed' ? 'Le micro ou la dictée est refusé. Autorise-les dans les réglages de Safari.' : trouble && trouble !== 'no-speech' && trouble !== 'aborted' ? `Le micro n’a pas marché (${trouble}).` : 'Je n’ai rien entendu.' })
  }
  view.set({ phase: 'hearing', said: '', answer: '', which: '' })
  use('play-and-record')
  try { mic.start() } catch (e) { ears = undefined; use('playback'); view.set({ phase: 'ready', answer: `Le micro n’a pas marché (${(e as Error).message}).` }) }
}

// The big button, and the buttons of the steering wheel.
export function press() {
  switch (view.state.phase) {
    case 'off': return
    case 'thinking': return
    case 'hearing': return ears?.stop()
    default: return hear()
  }
}

// Has to follow a touch, which lets the page play sound later.
export async function start(id: string, name: string) {
  use('playback')
  void speaker.play(wav(new Float32Array(4800))).catch(() => {})
  if ('speechSynthesis' in window) { chooseVoice(); speechSynthesis.onvoiceschanged = chooseVoice; speechSynthesis.speak(new SpeechSynthesisUtterance('')) }
  view.set({ id, name, phase: 'thinking', said: '', answer: '' })
  startEngine(id)
  link = follow(id, (p, e) => {
    const first = !project
    project = p; edits = e
    if (first) view.set({ phase: 'ready', length: p.length_seconds, part: within(0, 15, p.length_seconds), answer: 'Prêt. Appuie et parle.' })
  }, online => view.set({ online }))
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: name, artist: 'Offscreen' })
    for (const action of ['play', 'pause', 'nexttrack'] as const) try { navigator.mediaSession.setActionHandler(action, press) } catch { /* not known here */ }
  }
  try { await navigator.wakeLock?.request('screen') } catch { /* the screen may go dark */ }
}

export function leave() {
  hush(); ears?.abort(); ears = undefined; use('playback')
  link?.close(); engine?.terminate(); link = engine = project = before = clips = undefined; edits = []; mine = []; waiting.clear(); line = Promise.resolve()
  view.set({ phase: 'off', id: '', said: '', answer: '', which: '', turns: [], online: false })
}
