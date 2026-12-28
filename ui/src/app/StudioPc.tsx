import { useEffect } from 'react'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { useStore } from '../core/store.ts'
import { type State, studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { resolve } from '../sound/address.ts'
import { standingOf } from './pc.ts'
import { getProgram, isOlder, lookForProgram, program, renewal } from './program.ts'

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

// Always in the top bar: whether the PC with the plugins is there, and what it is doing. A click tells more.
export function StudioPc() {
  const there = useStudio(s => s.computer === true), version = useStudio(s => s.version), latest = useStore(program, s => s.latest), older = there && isOlder(version, latest)
  useEffect(() => { void lookForProgram() }, [there])
  const is = useStudio(s => standingOf(s).is), says = useStudio(s => standingOf(s).says), more = useStudio(s => standingOf(s).more), share = useStudio(s => standingOf(s).share)
  return (
    <button className="button quiet pc" data-is={is} aria-haspopup="menu" title="The Windows computer that plays your plugins" onClick={e => openMenu(e.currentTarget, details(), 'Studio PC')}>
      <span className="light" aria-hidden="true" /><span role={is === 'busy' ? undefined : 'status'}>{says}{more ? <span className="wide">, {more}</span> : older && is === 'on' && <span className="wide">, update ready</span>}</span>
      {share !== undefined && <span className="share" aria-hidden="true"><span style={{ width: `${Math.round(share * 100)}%` }} /></span>}
    </button>
  )
}

function connected(s: State): string {
  const { is } = standingOf(s)
  if (is === 'unknown') return 'The server can\'t be reached, so nobody knows'
  if (is === 'off') return 'Not connected. Turn it on and start "Offscreen Plugins", which connects by itself.'
  return s.computerName ? `Connected: ${s.computerName}` : 'Connected'
}
function has({ plugins, searching }: State): string {
  if (!plugins.length) return searching ? 'No plugins found yet' : 'No plugins found'
  const usable = plugins.filter(p => !p.problem), instruments = usable.filter(p => p.instrument).length, broken = plugins.length - usable.length
  return `${count(instruments, 'instrument')} and ${count(usable.length - instruments, 'effect')}${broken ? `, and ${count(broken, 'plugin')} with a problem` : ''}`
}

function details(): MenuItem[] {
  const s = studio.state, { is } = standingOf(s), here = is === 'on' || is === 'busy', now = renewal(s.version, program.state.latest, s.update)
  const sounds: MenuItem[] = s.bakes.map(b => {
    const layer = b.path.replace(/\/source$/, '')
    return {
      label: resolve(s.project!, s.catalogue!, layer)?.name ?? layer,
      hint: b.state === 'ready' ? 'recorded' : here && b.key in s.baking ? `recording, ${Math.round(s.baking[b.key]! * 100)} %` : here ? 'waits' : b.state === 'old' ? 'plays its last recording' : 'silent until the PC is on',
      run: () => { studio.select({ layer, setting: null, items: [] }); studio.show('sound') },
    }
  })
  return [
    { title: connected(s), live: connected },
    ...(here ? [{ title: has(s), live: has }, { label: 'Search for new plugins', disabled: s.searching, run: () => studio.searchPlugins() }] : []),
    ...(here && now.says ? [{ title: now.says, live: (s: State) => renewal(s.version, program.state.latest, s.update).says ?? 'The program is up to date' }] : []),
    ...(here && now.ask ? [{ label: 'Update the program now', run: () => studio.updateProgram() }] : []),
    { label: 'Download the program for Windows', ...(program.state.latest ? { hint: program.state.latest.split(' ')[0] } : {}), run: getProgram },
    ...(sounds.length ? ['-' as const, { title: 'Tracks that play a plugin' }, ...sounds] : []),
  ]
}
