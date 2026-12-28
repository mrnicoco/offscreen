// The messages that change a project, from Claude and from the browser.
import * as z from 'zod'
import type { Bake, Edit } from './store.ts'
import type { Project } from './projects.ts'

const json: z.ZodType<any> = z.json()
export const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('set'), at: z.string(), value: json }),
  z.strictObject({ op: z.literal('unset'), at: z.string() }),
  z.strictObject({ op: z.literal('add'), to: z.string(), item: z.record(z.string(), json), before: z.string().optional() }),
  z.strictObject({ op: z.literal('remove'), at: z.string() }),
  z.strictObject({ op: z.literal('move'), at: z.string(), to: z.string(), before: z.string().optional() }),
])
export const ref = z.union([z.string(), z.number()]).optional()
export const changes = [
  z.object({ do: z.literal('edit'), label: z.string().max(200), ops: z.array(operation).min(1).max(10000), ref }),
  z.object({ do: z.literal('undo'), edit: z.number(), force: z.boolean().optional(), ref }),
  z.object({ do: z.literal('restore'), edit: z.number(), ref }),
] as const
export const change = z.discriminatedUnion('do', [...changes])

export const carryOut = (project: Project, by: string, w: z.infer<typeof change>): Promise<Edit> =>
  w.do === 'edit' ? project.edit(by, w.label, w.ops) : w.do === 'undo' ? project.undo(by, w.edit, w.force) : project.restore(by, w.edit)

export const bakesOf = (bakes: Bake[]) => ({ type: 'bakes', bakes: bakes.map(({ path, key, state }) => ({ path, key, state })) })
export const brief = ({ n, at, by, label, undoes }: Edit) => ({ n, at, by, label, undoes })
// `sound` tells who calculates the sound for this page: the server, or the engine inside the browser.
export const opening = (project: Project, sound: 'server' | 'browser') => ({ type: 'project', id: project.id, sound, project: project.data, edits: project.edits.slice(-200).map(brief) })
