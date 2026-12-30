// The library of recorded instruments: choose one to play, or bring in more from files or from the web.
import { useEffect, useRef, useState } from 'react'
import type { Found } from '../../../server/src/instruments/groups.ts'
import { Dialog } from '../app/Dialog.tsx'
import { Icon } from '../controls/Icon.tsx'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { pitchName } from '../notes/notes.ts'
import { nameAt } from '../sound/Choices.tsx'
import { free } from '../../../server/src/instruments/free.ts'
import { forget, hear, keep, library, look, lookAt, type Pack, picked, play, refresh } from './library.ts'
import './sampler.css'

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`)
const has = (text: string, words: string) => words.toLowerCase().split(/\s+/).every(w => text.toLowerCase().includes(w))

export function InstrumentsWindow({ close }: { close: () => void }) {
  const { packs, track, offered, busy } = useStore(library, s => s), [words, setWords] = useState(''), [looking, setLooking] = useState(''), [over, setOver] = useState(false)
  const files = useRef<HTMLInputElement>(null), folder = useRef<HTMLInputElement>(null)
  useEffect(() => { void refresh() }, [])
  const find = async (name: string, how: () => Promise<NonNullable<typeof offered>>) => {
    setLooking(name)
    try {
      const found = await how()
      library.set({ offered: found })
      setWords('')
      if (found.found.length === 1) { const [only] = found.found; if (await keep(found, only!)) library.set({ offered: null }) }
    } catch (e) { studio.tell((e as Error).message) } finally { setLooking('') }
  }
  const take = (list: FileList | null) => { const all = picked(list ?? []); if (all.length) void find('these files', () => look(all)) }
  const some = packs?.some(p => p.instruments.length), waits = !!busy || !!looking
  return (
    <Dialog name="Instruments" className="instruments" close={close}>
      <header>
        {offered && <button className="button quiet" aria-label="Back to the library" onClick={() => library.set({ offered: null })}><Icon name="open" size={11} /></button>}
        <h2 className="cut">{offered ? offered.name : track ? `An instrument for ${nameAt(track)}` : 'Instruments'}</h2>
        {(some || offered) && <input className="field" type="search" autoFocus placeholder="Find" aria-label="Find an instrument" value={words} onChange={e => setWords(e.target.value)} />}
      </header>
      {offered ? <Offered words={words} packs={packs} /> : <>
        <div className="list" data-over={over || undefined} onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); take(e.dataTransfer.files) }}>
          {packs?.map(p => <Shelf key={p.id} pack={p} words={words} track={track} />)}
          {packs && !some && <p className="soft">The library is empty. Take the free orchestra below, or bring in SFZ files, SoundFonts (SF2, SF3) or recordings of your own. All projects share what is in here.</p>}
          {!packs && <p className="soft">Opening the library…</p>}
        </div>
        <footer>
          {free.map(f => <button key={f.name} className="button" disabled={waits} title={`${f.about}. ${f.licence}`} onClick={() => void find(f.name, () => lookAt(f))}><Icon name="plus" size={11} />{f.name}<span className="soft">free</span></button>)}
          <span className="grow" />
          <button className="button" disabled={waits} title="A SoundFont, or recordings that become one instrument" onClick={() => files.current!.click()}>Files…</button>
          <button className="button" disabled={waits} title="A folder with SFZ files and their recordings" onClick={() => folder.current!.click()}>Folder…</button>
          <input ref={files} type="file" hidden multiple accept=".sf2,.sf3,audio/*,.wav,.flac,.ogg,.aif,.aiff" onChange={e => { take(e.target.files); e.target.value = '' }} />
          <input ref={el => { folder.current = el; el?.setAttribute('webkitdirectory', '') }} type="file" hidden multiple onChange={e => { take(e.target.files); e.target.value = '' }} />
        </footer>
      </>}
      {(busy || looking) && <p className="busy" role="status">{busy ? `${busy.name}: ${busy.says}` : `Looking at ${looking}…`}</p>}
    </Dialog>
  )
}

function Shelf({ pack, words, track }: { pack: Pack; words: string; track: string | null }) {
  const [asks, setAsks] = useState('')
  const rows = pack.instruments.filter(i => has(`${i.name} ${pack.name}`, words))
  return rows.length > 0 && <section>
    <h3>{pack.name}{pack.licence && <span className="soft"> {pack.licence}</span>}</h3>
    {rows.map(i => <div key={i.id} className="instrument">
      <button className="button quiet" aria-label={`Hear ${i.name}`} title="Hear it" onClick={() => void hear(pack.id, i.id)}><Icon name="play" size={12} /></button>
      <button className="name" onClick={() => void play(pack.id, i.id, i.name)} title={track ? `Play ${nameAt(track)} with it` : 'New track with it'}><b className="cut">{i.name}</b>
        <span className="soft cut">{i.keys && `${pitchName(i.keys[0])} to ${pitchName(i.keys[1])}`}{i.switches.length > 1 && `, ${i.switches.length} ways to play`}, {size(i.bytes)}</span></button>
      {asks === i.id ? <button className="button small" autoFocus onBlur={() => setAsks('')} onClick={() => void forget(pack.id, i.id)}>Remove it for all projects</button>
        : <button className="button quiet small" aria-label={`Remove ${i.name}`} title="Remove" onClick={() => setAsks(i.id)}><Icon name="close" size={11} /></button>}
    </div>)}
  </section>
}

// What a folder, a SoundFont or a collection on the web holds.
function Offered({ words, packs }: { words: string; packs: Pack[] | null }) {
  const { offered, busy, track } = useStore(library, s => s), had = new Set(packs?.find(p => p.name === offered!.name)?.instruments.map(i => i.name)), stop = useRef(false)
  const rows = offered!.found.filter(f => has(f.name, words)), missing = rows.filter(f => !had.has(f.name))
  const all = async () => { stop.current = false; for (const f of missing) { if (stop.current) return; await keep(offered!, f) } }
  useEffect(() => () => { stop.current = true }, [])
  const one = async (f: Found) => { const kept = await keep(offered!, f); if (kept) await play(kept.pack, kept.id, f.name) }
  return <>
    <div className="list">{rows.map((f, i) => <div key={`${i} ${f.name}`} className="instrument"><span className="name"><b className="cut">{f.name}</b></span>
      {had.has(f.name) ? <span className="soft">In the library</span> : <>
        <button className="button small" disabled={!!busy} onClick={() => void keep(offered!, f)}>Keep</button>
        <button className="button small" disabled={!!busy} onClick={() => void one(f)}>{track ? 'Keep and use' : 'Keep and play'}</button></>}
    </div>)}</div>
    <footer>
      <span className="soft cut">{offered!.licence}{offered!.licence && offered!.url && ', '}{offered!.url && <a className="link" href={offered!.url} target="_blank" rel="noreferrer">{offered!.url.replace('https://', '')}</a>}</span><span className="grow" />
      {missing.length > 1 && <button className="button" disabled={!!busy} onClick={() => void all()}>Keep all {missing.length}{offered!.bytes && !words && !had.size ? `, up to ${size(offered!.bytes)}` : ''}</button>}
    </footer>
  </>
}
