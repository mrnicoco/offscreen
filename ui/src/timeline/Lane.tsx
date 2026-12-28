import { Icon } from '../controls/Icon.tsx'
import { useFound } from '../controls/useFound.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { heights } from './view.ts'

// The automation of one setting, under the row of its layer.
export function Lane({ at, width }: { at: string; width: number }) {
  const found = useFound(at), chosen = useStudio(s => s.selection.setting === at)
  if (!found) return null
  const name = found.trail.slice(1).map(s => s.name).join(', ')
  return (
    <div className={chosen ? 'row lane chosen' : 'row lane'} style={{ height: heights.lane }} data-own>
      <div className="head" style={{ paddingLeft: 12 }}>
        <button className="name cut grow" title={`Open ${name}`} onClick={() => { studio.select({ layer: found.layer, setting: at }); studio.show('sound') }}>{name}</button>
        <button className="mini" aria-label={`Close the lane of ${name}`} title="Close the lane. The automation stays." onClick={() => studio.closeLane(at)}><Icon name="close" size={11} /></button>
      </div>
      <div className="body" style={{ width }} />
    </div>
  )
}
