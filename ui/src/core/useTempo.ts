import { useMemo } from 'react'
import { Tempo } from './time.ts'
import type { Project } from './types.ts'
import { useStudio } from './useStudio.ts'

const none = { fps: 25, length_seconds: 0, tracks: [] } as unknown as Project

// Beats, bars, seconds and frames of the open project.
export function useTempo(): Tempo {
  const fps = useStudio(s => s.project?.fps), tempo = useStudio(s => s.project?.tempo), signatures = useStudio(s => s.project?.signatures)
  return useMemo(() => new Tempo({ ...none, ...(fps ? { fps } : {}), tempo, signatures } as Project), [fps, tempo, signatures])
}
