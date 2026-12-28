// The panels below the timeline. Each one lives in its own folder.
import type { ComponentType } from 'react'
import type { Tab } from '../core/studio.ts'

const Coming = () => null

export const lower: { id: Tab; name: string; Panel: ComponentType }[] = [
  { id: 'sound', name: 'Sound', Panel: Coming },
  { id: 'notes', name: 'Notes', Panel: Coming },
  { id: 'mixer', name: 'Mixer', Panel: Coming },
]
