// What Claude does with a sentence that somebody says in the car. The answer is spoken, so it is short, and it can come with
// a part of the film to listen to.
import Anthropic from '@anthropic-ai/sdk'
import * as z from 'zod'
import { type Json, locate, Mistake, type Obj, type Op, read } from './address.ts'
import { operation } from './messages.ts'
import type { Project } from './projects.ts'
import type { Sound } from './store.ts'
import { outline } from './tools.ts'

export type ClaudeSetup = { key: string; address?: string; model?: string }
export const question = z.object({
  words: z.string().min(1).max(1000), at: z.number().min(0), from: z.number().min(0), to: z.number().min(0),
  turns: z.array(z.object({ said: z.string().max(1000), answered: z.string().max(2000) })).max(8).default([]),
})
const hearing = z.object({ from: z.number().min(0), to: z.number().positive(), compare: z.boolean().default(false), solo: z.array(z.string()).max(50).default([]), mute: z.array(z.string()).max(50).default([]) })
export type Hearing = z.infer<typeof hearing>
export type Spoken = { say: string; edits: number[]; hear?: Hearing }

const by = 'Claude (car)', steps = 8

const instructions = `You are the voice assistant of Offscreen, an audio studio for film sound. The person is driving. They hear you through speech synthesis and can't look at a screen.
Answer in the language of the person, in one or two short spoken sentences, without markup, addresses, ids or lists. Say what you changed in words for the ear, such as "les cuivres sont deux décibels plus bas".
The sentence comes from speech recognition, so names of tracks can be spelled wrong. Take the closest one. If a wish has two very different meanings, ask one short question and change nothing.
Change the project with edit_project. One wish is one edit with a clear label. Make changes that can be heard but keep the character of the sound. Read a part with read_part before you change something whose present value you don't know.
You can't hear. Never say how it sounds, and let the person judge: after a change, call let_hear with "compare", for a part of 8 to 20 seconds where the change can be heard.
In the car, tracks, patterns, notes and recordings can't be deleted or replaced. If the person asks for that, add a comment for later instead ("add" to "comments" with id, at_seconds, text and by "You") and say so. Use the same kind of comment when they want to note something.`

const tools: Anthropic.Tool[] = [
  { name: 'read_part', description: 'Gives the JSON of one part of the project, such as "boom", "boom/lowpass" or "patterns/beat".', input_schema: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] } },
  { name: 'edit_project', description: 'Changes the project. All operations are done together, or none if one has a mistake.', input_schema: { type: 'object', required: ['label', 'operations'], properties: {
    label: { type: 'string', description: 'What this edit does, in a few words for the history' },
    operations: { type: 'array', items: { type: 'object', required: ['op'], properties: {
      op: { type: 'string', enum: ['set', 'unset', 'add', 'remove'] }, at: { type: 'string', description: 'For set, unset and remove' }, value: { description: 'For set' },
      to: { type: 'string', description: 'For add: the address of a list, such as "boom/inserts"' }, item: { type: 'object', description: 'For add' }, before: { type: 'string', description: 'For add: the id of the item it goes before' } } } } } } },
  { name: 'undo_edit', description: 'Takes back one edit, by its number in the history.', input_schema: { type: 'object', properties: { edit: { type: 'integer' } }, required: ['edit'] } },
  { name: 'let_hear', description: 'Plays a part of the film to the person after your answer. "compare" plays it as it was before this request, and then as it is now. "solo" and "mute" are addresses of tracks to hear alone or to leave out, only for this listening.', input_schema: { type: 'object', required: ['from', 'to'], properties: {
    from: { type: 'number', description: 'Seconds' }, to: { type: 'number', description: 'Seconds, 60 after "from" at most' }, compare: { type: 'boolean' }, solo: { type: 'array', items: { type: 'string' } }, mute: { type: 'array', items: { type: 'string' } } } } },
]

// Speech is easily misunderstood, so the car can't throw away what took long to make.
const precious = new Set(['tracks', 'children', 'patterns', 'source', 'notes', 'placements', 'clips', 'film', 'history', 'markers', 'signals', 'controls', 'master', 'tempo', 'signatures', 'comments', 'inserts', 'sends'])
const loose = /(^|\/)(inserts|sends|modulators)$/
export function guard(project: Obj, ops: Op[]) {
  const refuse = (what: string) => { throw new Mistake(`"${what}" can't be deleted, moved or replaced in the car. Add a comment for later instead`) }
  for (const op of ops) {
    if (op.op === 'add') continue
    if (op.op === 'move') refuse(op.at)
    const last = op.at.split('/').at(-1)!
    if (precious.has(last)) refuse(op.at)
    let place
    try { place = locate(project, op.at) } catch { continue }  // made by an operation before it, or a mistake that the edit explains
    if (place.in === 'list' ? !loose.test(place.list) : op.op === 'remove') refuse(op.at)
  }
}

export async function answer(claude: ClaudeSetup, project: Project, sound: Sound, format: string, asked: z.infer<typeof question>): Promise<Spoken> {
  const client = new Anthropic({ apiKey: claude.key, timeout: 45_000, maxRetries: 1, ...(claude.address ? { baseURL: claude.address } : {}) })
  const length = Number(project.data.length_seconds), edits: number[] = []
  let hear: Hearing | undefined

  const run = async (name: string, input: unknown): Promise<string> => {
    switch (name) {
      case 'read_part': {
        const part = JSON.stringify(read(project.data, z.object({ address: z.string() }).parse(input).address) as Json)
        return part.length > 40_000 ? `This part is too long (${part.length} characters). Read something inside it.` : part
      }
      case 'edit_project': {
        const { label, operations } = z.object({ label: z.string().max(200), operations: z.array(operation).min(1).max(200) }).parse(input)
        guard(project.data, operations)
        const { n } = await project.edit(by, label, operations)
        edits.push(n)
        return `Done. This is edit ${n}.`
      }
      case 'undo_edit': {
        const { n, label } = await project.undo(by, z.object({ edit: z.number().int() }).parse(input).edit)
        edits.push(n)
        return `Done. ${label}`
      }
      case 'let_hear': {
        const h = hearing.parse(input), from = Math.min(h.from, Math.max(0, length - 1))
        for (const address of [...h.solo, ...h.mute]) locate(project.data, address)
        hear = { ...h, from, to: Math.min(length, from + 60, Math.max(h.to, from + 1)) }
        return `It plays from ${hear.from} to ${hear.to} s after your answer.`
      }
      default: throw new Mistake(`there is no tool "${name}"`)
    }
  }

  const history = project.edits.slice(-10).map(e => `${e.n}. ${e.label} (${e.by})`).join('\n') || 'none'
  const said = asked.turns.map(t => `Person: ${t.said}\nYou: ${t.answered}`).join('\n')
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: `<project>\n${outline(project.data)}\n</project>\n<last_edits>\n${history}\n</last_edits>\n${said ? `<conversation>\n${said}\n</conversation>\n` : ''}The person last listened from ${asked.from} to ${asked.to} s and pressed the button at ${asked.at} s, so "here" means that moment.\n\nThey say now: ${asked.words}` }]
  const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: `${instructions}\n\n${format}\n\n## Catalogue\n\n${JSON.stringify(await sound.catalogue())}`, cache_control: { type: 'ephemeral' } }]

  for (let step = 0; step < steps; ++step) {
    let r: Anthropic.Message
    try { r = await client.messages.create({ model: claude.model ?? 'claude-sonnet-5-6', max_tokens: 8000, output_config: { effort: 'low' }, cache_control: { type: 'ephemeral' }, system, tools, messages }) }
    catch (e) {
      if (!(e instanceof Anthropic.APIError)) throw e
      console.error(`Claude answered ${e.status ?? 'nothing'}`)
      const say = e instanceof Anthropic.AuthenticationError ? 'La clé de Claude est refusée.' : e instanceof Anthropic.RateLimitError ? 'Claude est trop sollicité. Réessaie dans un instant.' : 'Je n’arrive pas à joindre Claude.'
      return { say: edits.length ? `${say} Une modification est déjà faite.` : say, edits, hear }
    }
    if (r.stop_reason !== 'tool_use') {
      const say = r.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join(' ').trim()
      return { say: (r.stop_reason === 'end_turn' && say) || (edits.length ? 'C’est fait.' : 'Je n’ai pas pu répondre à ça.'), edits, hear }
    }
    const results: Anthropic.ToolResultBlockParam[] = []
    for (const b of r.content) if (b.type === 'tool_use') {
      try { results.push({ type: 'tool_result', tool_use_id: b.id, content: await run(b.name, b.input) }) }
      catch (e) {
        if (!(e instanceof Mistake) && !(e instanceof z.ZodError)) throw e
        results.push({ type: 'tool_result', tool_use_id: b.id, is_error: true, content: e instanceof z.ZodError ? z.prettifyError(e) : e.message })
      }
    }
    messages.push({ role: 'assistant', content: r.content }, { role: 'user', content: results })
  }
  return { say: edits.length ? 'C’est fait, mais je n’ai pas tout terminé.' : 'Je n’y suis pas arrivé. Essaie de le dire autrement.', edits, hear }
}
