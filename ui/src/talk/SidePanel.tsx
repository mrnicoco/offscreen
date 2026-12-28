import { useEffect, useRef, useState } from 'react'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { PositionPanel } from '../mix/PositionPanel.tsx'
import { Picture } from '../picture/Picture.tsx'
import { Comments } from './Comments.tsx'
import { History } from './History.tsx'
import { side } from './side.ts'
import './talk.css'

export function SidePanel() {
  const mixing = useStudio(s => s.screen === 'mix'), asked = useStore(side, s => s.tab), tab = asked === 'position' && !mixing ? 'comments' : asked, open = useStudio(s => s.project!.comments?.filter(c => !c.done).length ?? 0)
  // What others changed since the history was last looked at.
  const newest = useStudio(s => s.edits.at(-1)?.n ?? 0), [seen, setSeen] = useState(newest), others = useStudio(s => s.edits.filter(e => e.n > seen && e.by !== 'You').length), last = useRef(newest)
  useEffect(() => { if (tab === 'history') setSeen(newest) }, [tab, newest])
  useEffect(() => {
    const news = studio.state.edits.filter(e => e.n > last.current && e.by !== 'You')
    last.current = newest
    if (news.length) studio.tell(news.length === 1 ? `${news[0]!.by}: ${news[0]!.label}` : `${news.at(-1)!.by} made ${news.length} changes`)
  }, [newest])
  return (
    <aside>
      <Picture />
      <div className="tabs" role="tablist" aria-label="About the project">
        {mixing && <button role="tab" aria-selected={tab === 'position'} onClick={() => side.set({ tab: 'position' })}>Position</button>}
        <button role="tab" aria-selected={tab === 'comments'} onClick={() => side.set({ tab: 'comments' })}>Comments{open > 0 && <i>{open}</i>}</button>
        <button role="tab" aria-selected={tab === 'history'} onClick={() => side.set({ tab: 'history' })}>History{others > 0 && <i className="new">{others} new</i>}</button>
      </div>
      <div className="talk" role="tabpanel" aria-label={{ position: 'Position', comments: 'Comments', history: 'History' }[tab]}>{tab === 'position' ? <PositionPanel /> : tab === 'comments' ? <Comments /> : <History />}</div>
    </aside>
  )
}
