import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { type State, studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { resolve } from '../sound/address.ts'
import { standingOf } from './pc.ts'

const program = 'https://github.com/mrnicoco/offscreen/releases/tag/plugin-program'
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

// Always in the top bar: whether the PC with the plugins is there, and what it is doing. A click tells more.
export function StudioPc() {
  const is = useStudio(s => standingOf(s).is), says = useStudio(s => standingOf(s).says), more = useStudio(s => standingOf(s).more), share = useStudio(s => standingOf(s).share)
  return (
    <button className="button quiet pc" data-is={is} aria-haspopup="menu" title="The Windows computer that plays your plugins" onClick={e => openMenu(e.currentTarget, details(), 'Studio PC')}>
      <span className="light" aria-hidden="true" /><span role={is === 'busy' ? undefined : 'status'}>{says}{more && <span className="wide">, {more}</span>}</span>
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
  const s = studio.state, { is } = standingOf(s), here = is === 'on' || is === 'busy'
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
    { label: 'Get the program for Windows', hint: 'on GitHub', run: () => { window.open(program, '_blank', 'noopener') } },
    ...(sounds.length ? ['-' as const, { title: 'Tracks that play a plugin' }, ...sounds] : []),
  ]
}
