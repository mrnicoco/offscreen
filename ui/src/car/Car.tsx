import { type ReactNode, useEffect, useState } from 'react'
import { type Listed, listProjects } from '../core/server.ts'
import { useStore } from '../core/store.ts'
import { check, heardMic, heardStereo, isBack, quit, testBack, testMic, testStereo } from './check.ts'
import { canHear, leave, type Phase, press, start, type, view } from './drive.ts'

const minutes = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const words: Record<Phase, string> = { off: '', ready: 'Parler', hearing: 'Je t’écoute', thinking: 'Un instant', talking: 'Interrompre', playing: 'Parler' }

export function Car() {
  const id = useStore(view, s => s.id), [testing, setTesting] = useState(false)
  return testing ? <Check close={() => { quit(); setTesting(false) }} /> : id ? <Drive /> : <Choose test={() => setTesting(true)} />
}

function Choose({ test }: { test: () => void }) {
  const [list, setList] = useState<Listed[]>(), [problem, setProblem] = useState('')
  useEffect(() => { listProjects().then(setList, e => setProblem(e.message)) }, [])
  return (
    <main className="car choose">
      <h1>En voiture</h1>
      <p>À l’arrêt, relie l’iPhone à la voiture, puis commence par le test du son.</p>
      <button className="wide first" onClick={test}>Tester le son de la voiture</button>
      <h2>Travailler sur un projet</h2>
      {problem && <p className="wrong">{problem}</p>}
      {list?.length === 0 && <p>Il n’y a pas encore de projet.</p>}
      {list?.map(p => <button key={p.id} className="wide" onClick={() => void start(p.id, p.name || p.id)}><b>{p.name || p.id}</b><span>{minutes(p.seconds)}</span></button>)}
    </main>
  )
}

function Drive() {
  const s = useStore(view, s => s), [text, setText] = useState('')
  return (
    <main className="car drive" data-phase={s.phase}>
      <header><button className="small" onClick={leave}>Quitter</button><b className="cut">{s.name}</b><span className={s.online ? 'dot on' : 'dot'}>{s.online ? 'En ligne' : 'Hors ligne'}</span></header>
      <button className="talk" onClick={press} disabled={s.phase === 'thinking'} aria-label={words[s.phase]}><i />{words[s.phase]}</button>
      <section aria-live="polite">
        {s.said && <p className="said">{s.said}</p>}
        <p className="answer">{s.which ? ({ before: 'A, avant', after: 'B, après', only: 'Lecture' }[s.which]) : s.answer}</p>
        <p className="part">{minutes(s.part.from)} à {minutes(s.part.to)}{s.part.solo ? ', piste seule' : ''}{s.took ? `, calculé en ${(s.took / 1000).toFixed(1)} s` : ''}</p>
      </section>
      <nav>
        <button disabled={s.phase === 'thinking'} onClick={() => void type('avant')}>A, avant</button><button disabled={s.phase === 'thinking'} onClick={() => void type('après')}>B, après</button><button disabled={s.phase === 'thinking'} onClick={() => void type('annule')}>Annuler</button>
      </nav>
      <details open={!canHear}><summary>Écrire, à l’arrêt</summary>
        <form onSubmit={e => { e.preventDefault(); if (text.trim()) { void type(text.trim()); setText('') } }}><input aria-label="Ta demande" placeholder="Joue de 5 à 15 secondes" value={text} onChange={e => setText(e.target.value)} /><button disabled={s.phase === 'thinking'}>Envoyer</button></form>
        {!s.claude && <p>Claude n’est pas relié : seules les commandes simples marchent. Dis « aide » pour les entendre.</p>}
      </details>
    </main>
  )
}

function Check({ close }: { close: () => void }) {
  const { step, lines, problem } = useStore(check, s => s), [sides, setSides] = useState<boolean>(), [copied, setCopied] = useState(false)
  const ask = (question: string, ...answers: ReactNode[]) => <><h2>{question}</h2>{answers}</>
  const button = (label: string, run: () => void, first = false) => <button key={label} className={first ? 'wide first' : 'wide'} onClick={run}>{label}</button>
  return (
    <main className="car check">
      <header><button className="small" onClick={close}>Fermer</button><b>Test du son</b></header>
      {step === 'start' && <><p>Voiture à l’arrêt, iPhone relié en Bluetooth, volume normal. Le test dure environ une minute.</p>
        <ol><li>Un son à gauche, puis à droite, puis un souffle aigu de chaque côté.</li><li>Des notes de plus en plus aiguës, micro ouvert.</li><li>Le souffle aigu, jusqu’à ce que la stéréo revienne.</li></ol>{button('Commencer', () => void testStereo(), true)}</>}
      {step === 'stereo' && <p className="big">Écoute la voiture…</p>}
      {step === 'asked-stereo' && (sides === undefined
        ? ask('As-tu entendu la gauche, puis la droite ?', button('Oui', () => setSides(true), true), button('Non, le son était au milieu', () => setSides(false)))
        : ask('Et le souffle aigu, était-il net ?', button('Oui, net', () => { heardStereo(sides, true); setSides(undefined) }, true), button('Absent ou étouffé', () => { heardStereo(sides, false); setSides(undefined) })))}
      {step === 'mic' && <Mic />}
      {step === 'asked-mic' && ask('D’où venaient les notes ?', button('De la voiture, claires', () => { void heardMic('car'); testBack() }), button('De la voiture, étouffées', () => { void heardMic('dull'); testBack() }), button('Du téléphone', () => { void heardMic('phone'); testBack() }))}
      {step === 'back' && ask('Le micro est fermé. Appuie dès que le souffle est net, à gauche et à droite, dans la voiture.', button('C’est revenu', () => isBack(true), true), button('Ça ne revient pas', () => isBack(false)))}
      {step === 'over' && <>{problem && <p className="wrong">{problem}</p>}<h2>Résultat</h2><pre>{lines.join('\n')}</pre>
        {button(copied ? 'Copié' : 'Copier le résultat', () => void navigator.clipboard.writeText(lines.join('\n')).then(() => setCopied(true), () => {}), true)}{button('Recommencer', quit)}</>}
    </main>
  )
}
function Mic() {
  const [on, setOn] = useState(false)
  return on ? <p className="big">Écoute les notes…</p> : <><h2>Maintenant, micro ouvert</h2><p>La page va demander le micro. Note bien d’où sort le son : la voiture ou le téléphone.</p><button className="wide first" onClick={() => { setOn(true); void testMic() }}>Ouvrir le micro</button></>
}
