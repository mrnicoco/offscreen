import { useEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from '../app/Dialog.tsx'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { type Call, index, search, type Thing } from './things.ts'

// Finds, sets and does anything by name.
export function Find({ calls, close }: { calls: (Call & { run: () => void })[]; close: () => void }) {
  const project = useStudio(s => s.project!), catalogue = useStudio(s => s.catalogue!), [query, setQuery] = useState(''), [chosen, setChosen] = useState(0), list = useRef<HTMLDivElement>(null)
  const all = useMemo(() => index(project, catalogue, calls), [project, catalogue, calls]), found = useMemo(() => search(all, query), [all, query])
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [chosen, query])

  const act = (t: Thing) => {
    close()
    const { deed } = t, go = (at: { layer: string; setting: string | null }) => { studio.select({ ...at, items: [] }); studio.show('sound') }
    if (deed.do === 'edit') { studio.edit(deed.label, deed.ops); if (deed.then) go(deed.then) }
    if (deed.do === 'show') go(deed.at)
    if (deed.do === 'automate') studio.automate(deed.at)
    if (deed.do === 'seek') studio.seek(deed.seconds)
    if (deed.do === 'pattern') {
      const use = everyPlacement(deed.id)
      studio.select({ layer: use?.track ?? studio.state.selection.layer, setting: null, items: use ? [use.at] : [] }); studio.show('notes')
    }
    if (deed.do === 'call') calls.find(c => c.name === deed.name)?.run()
  }
  return (
    <Dialog name="Find or do anything" className="find" close={close}>
      <input autoFocus role="combobox" aria-expanded="true" aria-controls="found" aria-activedescendant={`found-${chosen}`} value={query} placeholder="Find it, set it or do it" aria-label="Find or do anything" spellCheck={false}
        onChange={e => { setQuery(e.target.value); setChosen(0) }}
        onKeyDown={e => {
          const by = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key]
          if (by) { e.preventDefault(); setChosen(Math.min(found.length - 1, Math.max(0, chosen + by))) }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); const t = found[chosen]; if (t) act(t) }
        }} />
      <p className="soft">{query.trim() ? (found.length ? 'Enter does the chosen one. Up and down to choose.' : 'Nothing has this name. Try the name of a sound, a setting or an effect.') : 'Try: body threshold -30, add delay to tail, LFO on cutoff, mute strings, tempo 96, 0:12. In orange, what moves by itself:'}</p>
      <div ref={list} id="found" role="listbox" aria-label="Found">{found.map((t, i) => (
        <button key={i} id={`found-${i}`} role="option" aria-selected={i === chosen} tabIndex={-1} onPointerMove={() => { if (i !== chosen) setChosen(i) }} onClick={() => act(t)}>
          <b className={t.moves ? 'cut moves' : 'cut'}>{t.name}</b><span className="soft cut grow">{t.where}</span>{t.value && <span className={t.moves ? 'moves' : 'soft'}>{t.value}</span>}
        </button>
      ))}</div>
    </Dialog>
  )
}

function everyPlacement(pattern: string): { track: string; at: string } | undefined {
  const walk = (layers: { id: string; children?: unknown[]; source?: { placements?: { id: string; pattern: string }[] } }[], outside: string): { track: string; at: string } | undefined => {
    for (const l of layers) {
      const track = outside + l.id, p = l.source?.placements?.find(p => p.pattern === pattern)
      if (p) return { track, at: `${track}/source/placements/${p.id}` }
      const inside = l.children && walk(l.children as typeof layers, `${track}/`)
      if (inside) return inside
    }
  }
  return walk(studio.state.project!.tracks as never, '')
}
