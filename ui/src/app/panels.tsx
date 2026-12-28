// The panels below the timeline. Each one lives in its own folder.
import type { ComponentType } from 'react'
import type { Tab } from '../core/studio.ts'
import { MovementPanel } from '../mix/MovementPanel.tsx'
import { NotesPanel } from '../notes/NotesPanel.tsx'
import { MixerPanel } from '../sound/MixerPanel.tsx'
import { SoundPanel } from '../sound/SoundPanel.tsx'

export const lower: { id: Tab; name: string; Panel: ComponentType }[] = [
  { id: 'sound', name: 'Sound', Panel: SoundPanel },
  { id: 'notes', name: 'Notes', Panel: NotesPanel },
  { id: 'mixer', name: 'Mixer', Panel: MixerPanel },
  { id: 'movement', name: 'Movement', Panel: MovementPanel },
]
