// MIDI files go through the server, whose engine reads and writes them.
import { get } from '../core/server.ts'

const base = (project: string) => `/api/projects/${encodeURIComponent(project)}/midi`

/** Everything, one track or one pattern as a file to save. */
export function save(project: string, what: { track?: string; pattern?: string } = {}) {
  const link = document.createElement('a')
  link.href = `${base(project)}?${new URLSearchParams(what)}`
  link.download = ''
  link.click()
}

/** Adds a file: to new tracks, or as a pattern on a track that is there. */
export async function load(project: string, file: File, at: number, track?: string): Promise<string> {
  const query = new URLSearchParams({ name: file.name.replace(/\.midi?$/i, ''), at: String(at), ...(track ? { track } : {}) })
  const { remarks } = await get<{ remarks?: string }>(`${base(project)}?${query}`, { method: 'POST', body: file })
  return remarks ?? ''
}

export function choose(then: (file: File) => void) {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.mid,.midi,audio/midi' })
  input.onchange = () => { if (input.files?.[0]) then(input.files[0]) }
  input.click()
}
