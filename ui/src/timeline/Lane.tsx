import { useCallback } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { useFound } from '../controls/useFound.ts'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { startOf } from '../sound/clock.ts'
import { CurveLane, CurveTools } from '../sound/CurveLane.tsx'
import { heights, table, view } from './view.ts'

// The automation of one setting, under the row of its layer.
export function Lane({ at, width }: { at: string; width: number }) {
  const found = useFound(at), chosen = useStudio(s => s.selection.setting === at), zoom = useStore(view, s => s.zoom)
  // Of a layer with several clips, the lane shows the one at the playhead. It follows when the film stops somewhere else.
  const start = useStudio(s => startOf(s.project!, at, studio.now()))
  const snap = useCallback((seconds: number) => table.tempo.snap(seconds, view.state.grid === 'bar' ? 1 : view.state.grid), [])
  if (!found) return null
  const name = found.trail.slice(1).map(s => s.name).join(', ')
  return (
    <div className={chosen ? 'row lane chosen' : 'row lane'} style={{ height: heights.lane }} data-own>
      <div className="head" style={{ paddingLeft: 12 }}>
        <div className="grow">
          <button className="name cut" title={`Open ${name}`} onClick={() => { studio.select({ layer: found.layer, setting: at }); studio.show('sound') }}>{name}</button>
          <CurveTools at={at} />
        </div>
        <button className="mini" aria-label={`Close the lane of ${name}`} title="Close the lane. The automation stays." onClick={() => studio.closeLane(at)}><Icon name="close" size={11} /></button>
      </div>
      <div className="body" style={{ flex: 'none', width }}><CurveLane at={at} start={start} pixelsPerSecond={zoom} height={heights.lane} snap={snap} /></div>
    </div>
  )
}
