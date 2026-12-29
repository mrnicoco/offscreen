import { useEffect, useRef, useState } from 'react'
import { studio } from '../core/studio.ts'
import { Dialog } from './Dialog.tsx'

// Where each chapter of public/tutorial/offscreen.mp4 starts, in seconds.
const chapters: [number, string][] = [
  [0, 'Introduction'], [10.9, 'Créer un projet'], [35, 'Poser un rythme'], [56.5, 'Écrire une mélodie'], [85.1, 'Façonner le son'], [112.6, 'Suivre l’image'],
  [148.3, 'Mixer'], [163.1, 'Travailler avec Claude'], [192.6, 'Exporter'], [214.1, 'Résultat'],
]

export function Tutorial({ close }: { close: () => void }) {
  const film = useRef<HTMLVideoElement>(null), [src, setSrc] = useState<string>(), [failed, setFailed] = useState(false), [at, setAt] = useState(0)
  // The film is loaded whole, because the server sends the files of the interface only in one piece, and a player then can’t jump to a chapter.
  useEffect(() => {
    const stop = new AbortController()
    let url: string | undefined
    if (studio.state.playing) studio.toggle()
    fetch('/tutorial/offscreen.mp4', { signal: stop.signal }).then(async r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const whole = await r.blob()
      if (!stop.signal.aborted) setSrc(url = URL.createObjectURL(whole))
    }).catch(() => { if (!stop.signal.aborted) setFailed(true) })
    return () => { stop.abort(); if (url) URL.revokeObjectURL(url) }
  }, [])
  const now = chapters.findLastIndex(([start]) => start <= at + 0.05)
  return (
    <Dialog name="Tutorial" className="tutorial" close={close}>
      <div className="screen">
        {src ? <video ref={film} src={src} controls autoPlay playsInline onTimeUpdate={e => setAt(e.currentTarget.currentTime)}><track kind="subtitles" src="/tutorial/offscreen.vtt" srcLang="fr" label="Français" /></video>
          : <p role="status">{failed ? 'The tutorial can’t be loaded' : 'Loading the tutorial…'}</p>}
      </div>
      <nav aria-label="Chapters" lang="fr">{chapters.map(([start, name], i) => <button key={name} className="button" aria-pressed={i === now} disabled={!src} onClick={() => { film.current!.currentTime = start; void film.current!.play() }}>{name}</button>)}</nav>
    </Dialog>
  )
}
