// The panels below the timeline. Each one lives in its own folder.
import type { ComponentType } from 'react'
import type { Tab } from '../core/studio.ts'

import { MixerPanel } from '../sound/MixerPanel.tsx'
import { SoundPanel } from '../sound/SoundPanel.tsx'

const Coming = () => null

export const lower: { id: Tab; name: string; Panel: ComponentType }[] = [
  { id: 'sound', name: 'Sound', Panel: SoundPanel },
  { id: 'notes', name: 'Notes', Panel: Coming },
  { id: 'mixer', name: 'Mixer', Panel: MixerPanel },
]
