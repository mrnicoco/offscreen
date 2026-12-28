import { type ReactNode, useEffect, useRef } from 'react'

// A window over the studio. Escape and a click beside it close it.
export function Dialog({ name, className = '', close, children }: { name: string; className?: string; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = box.current!; if (!d.open) d.showModal(); return () => d.close() }, [])
  return <dialog ref={box} className={className} aria-label={name} onCancel={e => { e.preventDefault(); close() }} onPointerDown={e => { if (e.target === e.currentTarget) close() }}><div>{children}</div></dialog>
}
