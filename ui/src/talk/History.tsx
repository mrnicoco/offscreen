import { useMemo, useState } from 'react'
import { openMenu } from '../controls/menu.tsx'
import { studio, undoneOf } from '../core/studio.ts'
import type { Edit } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }), day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const time = (at: string) => { const d = new Date(at); return (d.toDateString() === new Date().toDateString() ? clock : day).format(d) }

// An undo is not a step of its own here: the step that it takes back is crossed out, and can be done again.
export function stepsOf(edits: Edit[]): { edit: Edit; redo?: number }[] {
  const undone = undoneOf(edits)
  return edits.filter(e => !e.undoes).map(edit => ({ edit, ...(undone.has(edit.n) ? { redo: edits.findLast(x => x.undoes?.includes(edit.n) && !undone.has(x.n))?.n } : {}) })).reverse()
}

export function History() {
  const edits = useStudio(s => s.edits), [who, setWho] = useState<string | null>(null)
  const steps = useMemo(() => stepsOf(edits), [edits]), names = [...new Set(edits.map(e => e.by))]
  return (
    <div className="history">
      {names.length > 1 && <div className="group" role="group" aria-label="Whose changes">
        {[null, ...names].map(n => <button key={n} className="button" aria-pressed={who === n} onClick={() => setWho(n)}>{n ?? 'All'}</button>)}
      </div>}
      {!steps.length && <p className="soft">Every change is listed here, yours and Claude's. Each one can be undone on its own, also when others came after it.</p>}
      <ol>{steps.filter(s => !who || s.edit.by === who).map(({ edit, redo }) => (
        <li key={edit.n} className={redo === undefined ? '' : 'undone'} onContextMenu={e => { e.preventDefault(); menu(e.currentTarget, edit) }}>
          <div className="grow"><span className="did">{edit.label || 'A change'}</span><span className="soft"><b className={edit.by === 'You' ? '' : 'moves'}>{edit.by}</b> {time(edit.at)}</span></div>
          <button className="button small" onClick={() => studio.undoEdit(redo ?? edit.n)}>{redo === undefined ? 'Undo' : 'Redo'}</button>
          <button className="button small quiet" aria-label={`More about ${edit.label}`} aria-haspopup="menu" onClick={e => menu(e.currentTarget, edit)}>…</button>
        </li>
      ))}</ol>
    </div>
  )
}
const menu = (place: Element, edit: Edit) => openMenu(place, [
  { label: 'Go back to how it was then', hint: 'takes back all that came after', disabled: studio.state.edits.at(-1)?.n === edit.n, run: () => studio.restore(edit.n) },
  { label: 'Go back to just before', hint: 'takes back this one too', run: () => studio.restore(edit.n - 1) },
])
