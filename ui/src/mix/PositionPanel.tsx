// Where the chosen sound is, and what moves it.
import { Setting } from '../controls/Setting.tsx'
import { openMenu } from '../controls/menu.tsx'
import { useStore } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { objects, type Op } from '../sound/types.ts'
import { allSounds, mix, ownPlace, putTo, root } from './mix.ts'
import { beatsOf, names, onScreen, opens, soundOf, still, turning, type Way, wayOf } from './place.ts'

const spots: [string, number, number][] = [['Front', 0, 0], ['Left', 90, 0], ['Right', -90, 0], ['Behind', 180, 0], ['Above', 0, 70]]
const ways: [Way, string][] = [['still', 'Nothing'], ['path', 'A path'], ['turn', 'A turn'], ['film', 'The film']]
const about: Record<Way, string> = {
  still: 'It stays where you put it.', path: 'It follows the lines in Movement. Drag it to move the whole path.', turn: 'It goes around you in time with the music.',
  film: 'It stays on the point that you follow in the picture.', other: 'Modulators move it. The Sound panel shows them.',
}

export function PositionPanel() {
  const project = useStudio(s => s.project), layer = useStudio(s => s.selection.layer), headphones = useStudio(s => s.headphones), playing = useStudio(s => s.playing), recording = useStore(mix, s => s.recording)
  const sound = project && soundOf(allSounds(), layer)
  const ears = !headphones && <p className="hint">You hear the stereo mix, where places change nothing. <button className="link" onClick={() => studio.wear(true)}>Listen on headphones</button></p>
  if (!sound) return <div className="position"><h2>Master</h2><p className="soft">The master has no place. Its effects work on what your two ears hear. Choose a sound to place it.</p>{ears}</div>

  const { at, name } = sound, open = opens(root(), sound.layer, at), way = wayOf(sound.layer), beats = beatsOf(sound.layer), inside = objects(sound.layer.children).length
  const edit = (label: string, ops: Op[]) => { if (ops.length) studio.edit(label, ops) }
  const go = (next: Way, place: Element) => {
    const own = ownPlace(at), groups = sound.groups.map(g => ownPlace(g))
    if (next === 'still') return edit(`${name} stays in its place`, still(sound, own))
    if (next === 'path') {
      if (way !== 'path' && way !== 'still') edit(`${name} stays in its place`, still(sound, own))
      studio.show('movement')
      return
    }
    if (next === 'turn') return edit(`${name} goes around you`, turning(sound, own, beats || 16))
    const points = (studio.state.project!.signals ?? []).map(s => /^(point-(\d+))-x$/.exec(s.id)).filter(m => m !== null)
    if (!points.length) return studio.tell(studio.state.project!.film ? 'Click "Follow a point" under the picture first, and then a thing in the film' : 'Bring in a film first, and follow a point in it')
    const follow = (point: string, n: string) => edit(`${name} follows point ${n} of the film`, onScreen(sound, own, groups, point))
    if (points.length === 1) return follow(points[0]![1]!, points[0]![2]!)
    openMenu(place, [{ title: 'Stay on' }, ...points.map(p => ({ label: `Point ${p[2]}`, run: () => follow(p[1]!, p[2]!) }))], 'Points of the film')
  }
  return (
    <div className="position">
      <h2 className="cut">{name}</h2>
      <div className="knobs">
        <Setting at={`${at}/${names.az}`} label={open ? 'Turn' : undefined} /><Setting at={`${at}/${names.el}`} /><Setting at={`${at}/${names.d}`} />{!open && <Setting at={`${at}/${names.w}`} />}
      </div>
      {open && <p className="soft">Turns its {inside} sounds together. Each one keeps its own place.</p>}
      {!open && sound.kind === 'group' && inside > 1 && <p className="soft">Its sounds stay together, because {sound.layer.width_deg !== undefined && !objects(sound.layer.inserts).length ? 'the group has a width' : 'effects or sends mix them'}.</p>}
      {!open && <div className="choices" role="group" aria-label="Places">{spots.map(([label, az, el]) => <button key={label} className="button small" onClick={() => edit(`${name}: ${label.toLowerCase()}`, putTo(sound, { az, el }))}>{label}</button>)}</div>}
      <h3>Move it with</h3>
      <div className="choices" role="group" aria-label="Move it with">{ways.map(([w, label]) => <button key={w} className="button small" aria-pressed={way === w} onClick={e => go(w, e.currentTarget)}>{label}</button>)}</div>
      {way === 'turn' && <div className="choices" role="group" aria-label="One turn takes">{[8, 16, 32].map(n => <button key={n} className="button small" aria-pressed={beats === n} onClick={() => edit(`A turn of ${name} takes ${n} beats`, turning(sound, ownPlace(at), n))}>{n} beats</button>)}</div>}
      <p className="soft">{about[way]}</p>
      {!open && <>
        <button className="button record" aria-pressed={recording} onClick={() => mix.set({ recording: !recording })}>{recording ? 'Recording' : 'Record a movement'}</button>
        <p className="soft">{recording ? (playing ? 'Drag the sound now. What you do is written down.' : 'Press Play, and then drag the sound.') : 'Move the sound by hand while the film plays.'}</p>
      </>}
      {ears}
    </div>
  )
}
