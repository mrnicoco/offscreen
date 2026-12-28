import { useEffect, useRef, useState } from 'react'
import { openMenu } from '../controls/menu.tsx'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import type { Comment, Obj } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import { useTempo } from '../core/useTempo.ts'
import { fresh } from '../sound/edits.ts'
import { showComment, side } from './side.ts'
import { whereIs } from './where.ts'

const none: Comment[] = []

// Notes at a moment of the film, about anything in it. Claude reads the same list.
export function Comments() {
  const comments = useStudio(s => s.project!.comments) ?? none, chosen = useStore(side, s => s.comment), writing = useStore(side, s => s.writing)
  const [text, setText] = useState(''), [at, setAt] = useState<{ seconds: number; address?: string } | null>(null), [done, setDone] = useState(false), field = useRef<HTMLTextAreaElement>(null), first = useRef(writing)
  const project = useStudio(s => s.project!), catalogue = useStudio(s => s.catalogue!), tempo = useTempo()
  const here = () => { const { selection: { items, setting, layer } } = studio.state, address = items.length === 1 ? items[0]! : setting ?? layer; return { seconds: studio.now(), ...(address === 'master' ? {} : { address }) } }
  useEffect(() => { if (writing !== first.current) { first.current = writing; setAt(here()); field.current?.focus() } }, [writing])
  useEffect(() => { document.querySelector(`[data-comment="${CSS.escape(chosen ?? '')}"]`)?.scrollIntoView({ block: 'nearest' }) }, [chosen])

  const add = () => {
    if (!text.trim()) return
    const place = at ?? here(), id = fresh(comments.map(c => c.id), 'comment')
    studio.edit(`Comment: ${text.trim().slice(0, 60)}`, [{ op: 'add', to: 'comments', item: { id, at_seconds: Number(place.seconds.toFixed(3)), ...(place.address ? { address: place.address } : {}), text: text.trim(), by: 'You' } }])
    setText(''); setAt(null); showComment(id)
  }
  const about = at?.address ? whereIs(project, catalogue, at.address)?.words : undefined
  const open = comments.filter(c => !c.done), shown = (done ? comments : open).toSorted((a, b) => a.at_seconds - b.at_seconds)
  return (
    <div className="comments">
      <form onSubmit={e => { e.preventDefault(); add() }}>
        <textarea ref={field} rows={2} value={text} placeholder="What should change here?" aria-label="New comment" onFocus={() => { if (!text) setAt(here()) }} onBlur={() => { if (!text) setAt(null) }}
          onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add() } if (e.key === 'Escape') { setText(''); setAt(null); e.currentTarget.blur() } }} />
        {at && <div className="place"><span className="grow">At {tempo.code(at.seconds)}{about && <>, about {about} <button type="button" className="link" onPointerDown={e => e.preventDefault()} onClick={() => setAt({ seconds: at.seconds })}>not about it</button></>}</span><button className="button small primary" disabled={!text.trim()}>Comment</button></div>}
      </form>
      {!comments.length && <p className="soft">Claude can read your comments. Write a few while you watch, and then ask Claude to work through them.</p>}
      <ol>{shown.map(c => {
        const where = c.address ? whereIs(project, catalogue, c.address) : undefined
        const go = () => { studio.seek(c.at_seconds); showComment(c.id); if (where) studio.select({ layer: where.layer, setting: where.setting, items: where.items }) }
        return (
          <li key={c.id} data-comment={c.id} className={`${c.done ? 'done' : ''}${chosen === c.id ? ' chosen' : ''}`}>
            <input type="checkbox" checked={!!c.done} aria-label="Done" title="Done" onChange={() => studio.edit(`${c.done ? 'Open again' : 'Done'}: ${c.text.slice(0, 60)}`, [c.done ? { op: 'unset', at: `comments/${c.id}/done` } : { op: 'set', at: `comments/${c.id}/done`, value: true }])} />
            <button className="grow" onClick={go}><span className="said">{c.text}</span><span className="soft">{c.by && c.by !== 'You' && <b className="moves">{c.by} </b>}{tempo.code(c.at_seconds)}{c.address && (where ? `, ${where.words}` : ', about something that is gone')}</span></button>
            <button className="button small quiet" aria-label="More" aria-haspopup="menu" onClick={e => openMenu(e.currentTarget, [
              { label: 'Move it to the playhead', run: () => studio.edit('Moved a comment', [{ op: 'set', at: `comments/${c.id}/at_seconds`, value: Number(studio.now().toFixed(3)) }]) },
              { label: 'Change the words', run: () => { setText(c.text); setAt({ seconds: c.at_seconds, ...(c.address ? { address: c.address } : {}) }); studio.edit('Took a comment back to change it', [remove(c)]); field.current?.focus() } },
              { label: 'Delete', run: () => studio.edit(`Deleted a comment: ${c.text.slice(0, 60)}`, [remove(c)]) },
            ])}>…</button>
          </li>
        )
      })}</ol>
      {comments.length > open.length && <button className="link" onClick={() => setDone(!done)}>{done ? 'Hide' : 'Show'} {comments.length - open.length} done</button>}
    </div>
  )
}
const remove = (c: Comment) => ({ op: 'remove', at: `comments/${c.id}` } as const satisfies { op: 'remove'; at: string } & Partial<Obj>)
