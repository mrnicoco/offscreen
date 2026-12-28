// A sound made by plugins of the studio PC: the chain, the settings that they share, and whether the recording is up to date.
import { Setting } from '../controls/Setting.tsx'
import type { Found } from './address.ts'
import { idOf, isObj, objects, type Obj } from './types.ts'
import { flip } from './edits.ts'
import { studio } from '../core/studio.ts'

export function PluginCard({ found }: { found: Found }) {
  const plugins = objects((found.value as Obj).plugins)
  return <>{plugins.map((p, i) => {
    const at = `${found.at}/${idOf(p)}`, name = String(p.name ?? `Plugin ${i + 1}`), off = p.bypass === true
    const shared = isObj(p.parameters) ? Object.keys(p.parameters) : []
    return <section key={at} className="card effect" data-card={at} data-off={off || undefined}>
      <header>
        <button className="power" aria-pressed={!off} aria-label={`${off ? 'Turn on' : 'Turn off'} ${name}`} title={off ? 'Turn on' : 'Turn off'} onClick={() => studio.edit(`Turned ${off ? 'on' : 'off'} ${name}`, [flip(at, 'bypass', !off)])}><span /></button>
        <h3 className="grow">{name}</h3>
      </header>
      <div className="body">{shared.length ? <div className="knobs two">{shared.map(n => <Setting key={n} at={`${at}/parameters/${n}`} />)}</div> : <p className="soft note">This plugin shares no settings yet.</p>}</div>
    </section>
  })}</>
}
