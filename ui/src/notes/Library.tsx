import { solid } from '../core/colour.ts'
import { memo, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { startDrag } from '../core/drag.ts'
import { nameOf, type Pattern } from '../core/types.ts'
import { drawPattern } from './drawPattern.ts'

export const lengthName = (beats: number, bar: number) => {
  const bars = beats / bar, n = (x: number) => String(Number(x.toFixed(2)))
  return bars >= 1 && Number.isInteger(bars) ? `${bars} ${bars === 1 ? 'bar' : 'bars'}` : `${n(beats)} ${beats === 1 ? 'beat' : 'beats'}`
}

export type Entry = { pattern: Pattern; used: number; drums: boolean }
type Props = {
  entries: Entry[]; open?: string; bar: number; colour: string; renaming?: string
  edit: (id: string) => void; menu: (id: string, e: MouseEvent<HTMLElement>) => void; create: () => void; rename: (id: string, name: string | undefined) => void
}

export function Library({ entries, open, bar, colour, renaming, edit, menu, create, rename }: Props) {
  return (
    <section className="nt-library" aria-label="Patterns">
      <header><b>Patterns</b><button className="button small" onClick={create} title="An empty pattern at the playhead">+ New</button></header>
      <div className="nt-list">
        {!entries.length && <span className="nt-none">Patterns you make appear here, to use again anywhere.</span>}
        {entries.map(({ pattern: p, used, drums }) => (
          <div key={p.id} className={`nt-pattern${p.id === open ? ' on' : ''}`} style={{ ['--nt-colour' as string]: solid(p.colour ?? colour) }} onContextMenu={e => { e.preventDefault(); menu(p.id, e) }}>
            {renaming === p.id ? <Name name={nameOf(p)} done={name => rename(p.id, name)} /> : <>
              <button title="Drag it onto the timeline to use it again. Click to edit it." onKeyDown={e => { if (e.key === 'Enter') edit(p.id) }}
                onPointerDown={e => { if (!e.button) startDrag(e, { kind: 'pattern', id: p.id }, { label: nameOf(p), click: () => edit(p.id) }) }}>
                <b>{nameOf(p)}</b><small>{lengthName(p.beats, bar)}{used > 1 ? `, used ${used} times` : used ? '' : ', not used'}</small>
                <Picture pattern={p} drums={drums} colour={solid(p.colour ?? colour)} />
              </button>
              <button className="nt-more" aria-haspopup="menu" aria-label={`More for ${nameOf(p)}`} onClick={e => menu(p.id, e)}>▾</button>
            </>}
          </div>
        ))}
      </div>
    </section>
  )
}

function Name({ name, done }: { name: string; done: (name: string | undefined) => void }) {
  const [text, setText] = useState(name), over = useRef(false)
  const end = (keep: boolean) => { if (!over.current) { over.current = true; done(keep && text.trim() && text.trim() !== name ? text.trim() : undefined) } }
  return <input autoFocus aria-label="Name of the pattern" value={text} onFocus={e => e.target.select()} onChange={e => setText(e.target.value)} onBlur={() => end(true)}
    onKeyDown={e => { if (e.key === 'Enter') end(true); if (e.key === 'Escape') { e.stopPropagation(); end(false) } }} />
}

const Picture = memo(({ pattern, drums, colour }: { pattern: Pattern; drums: boolean; colour: string }) => {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const el = canvas.current!, dense = devicePixelRatio || 1, width = el.clientWidth, height = el.clientHeight, c = el.getContext('2d')!
    el.width = width * dense; el.height = height * dense
    c.scale(dense, dense)
    drawPattern(c, pattern, { x: 0, y: 0, width, height }, colour, { drums })
  }, [pattern, drums, colour])
  return <canvas ref={canvas} aria-hidden="true" />
})
