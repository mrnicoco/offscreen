// A sound made by plugins of the studio PC: whether its recording is up to date, and the plugins with the settings that they share.
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { Setting } from '../controls/Setting.tsx'
import { useFound } from '../controls/useFound.ts'
import { studio } from '../core/studio.ts'
import type { Op } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import type { Found } from './address.ts'
import { Choices, Power } from './Choices.tsx'
import { idOf, isObj, objects, type Obj } from './types.ts'
import { wordsOf } from './words.ts'

export function PluginCard({ found }: { found: Found }) {
  const source = found.value as Obj, plugins = objects(source.plugins)
  const first = source.file === undefined ? 1 : 0  // the instrument stays in front, and a recording has none
  return <>
    <Recording found={found} />
    {plugins.map((p, i) => {
      const at = `${found.at}/${idOf(p)}`, move = (before?: Obj): Op[] => [{ op: 'move', at, to: `${found.at}/plugins`, ...(before ? { before: idOf(before) } : {}) }]
      return <Plugin key={at} at={at} {...(i > first ? { earlier: move(plugins[i - 1]) } : {})} {...(i >= first && i < plugins.length - 1 ? { later: move(plugins[i + 2]) } : {})} fixed={i < first} />
    })}
  </>
}

// The studio PC records these sounds ahead of time, after every change that they need it for.
function Recording({ found }: { found: Found }) {
  const bake = useStudio(s => s.bakes.find(b => b.path === found.at)), done = useStudio(s => (bake ? s.baking[bake.key] : undefined)), computer = useStudio(s => s.computer)
  const source = found.value as Obj, take = typeof source.take === 'number' ? source.take : 1
  const waits = bake && bake.state !== 'ready'
  const says = !bake ? 'No recording yet' : bake.state === 'ready' ? 'Up to date' : done !== undefined ? `Recording, ${Math.round(done * 100)} %` : computer === false ? 'Waits for the studio PC' : 'Waits to be recorded'
  return <section className="card recording">
    <header><h3>Recording</h3></header>
    <div className="body stack">
      <p role="status" data-waits={waits || undefined}><b>{says}</b></p>
      {waits && done !== undefined && <progress value={done} aria-label="Recording" />}
      {bake?.state === 'old' && <p className="soft">You hear the sound from before the last change.</p>}
      {bake?.state === 'missing' && <p className="soft">This layer is silent until then.</p>}
      <button className="button" title="Records it again, for a plugin that never plays twice the same" onClick={() => studio.edit(`Recorded ${wordsOf(found)} again`, [{ op: 'set', at: `${found.at}/take`, value: take + 1 }])}>Record again</button>
      <Choices found={found} />
    </div>
  </section>
}

function Plugin({ at, earlier, later, fixed }: { at: string; earlier?: Op[]; later?: Op[]; fixed: boolean }) {
  const found = useFound(at)
  if (!found) return null
  const plugin = found.value as Obj, shared = isObj(plugin.parameters) ? Object.keys(plugin.parameters) : [], words = wordsOf(found)
  const more: MenuItem[] = [
    { label: 'Move earlier', disabled: !earlier, run: () => studio.edit(`Moved ${words} earlier`, earlier!) },
    { label: 'Move later', disabled: !later, run: () => studio.edit(`Moved ${words} later`, later!) },
    '-', { label: 'Remove', disabled: fixed, run: () => { studio.select({ setting: null }); studio.edit(`Removed ${words}`, [{ op: 'remove', at }]) } },
  ]
  return <section className="card effect" data-card={at} data-off={plugin.bypass === true || undefined}>
    <header>
      <Power found={found} /><h3 className="grow">{found.name}</h3>
      <button className="button quiet small" aria-haspopup="menu" aria-label={`More for ${found.name}`} onClick={e => openMenu(e.currentTarget, more, `More for ${found.name}`)}>•••</button>
    </header>
    <div className="body">{shared.length ? <div className="knobs two">{shared.map(n => <Setting key={n} at={`${at}/parameters/${n}`} />)}</div> : <p className="soft note">This plugin shares no settings yet.</p>}</div>
  </section>
}
