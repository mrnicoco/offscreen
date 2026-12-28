import type { Catalogue, Project } from '../core/types.ts'
import { nameOf } from '../core/types.ts'
import { resolve } from '../sound/address.ts'
import { wordsOf } from '../sound/words.ts'

// The words for what an address points at: a layer, a setting, or a clip such as "boom/clips/first". Nothing if it is gone.
export function whereIs(project: Project, catalogue: Catalogue, address: string): { words: string; layer: string; setting: string | null; items: string[] } | undefined {
  const inside = /^(.+?)\/(?:clips|source\/placements)\/([^/]+)$/.exec(address)
  if (inside) {
    const layer = resolve(project, catalogue, inside[1]!), l = layer?.value as { clips?: { id: string; name?: string }[]; source?: { placements?: { id: string; pattern: string }[] } } | undefined
    const clip = l?.clips?.find(c => c.id === inside[2]), placement = l?.source?.placements?.find(p => p.id === inside[2])
    if (!layer || (!clip && !placement)) return undefined
    const pattern = placement && project.patterns?.find(p => p.id === placement.pattern)
    return { words: pattern ? `${nameOf(pattern)} in ${layer.name}` : clip?.name ? `${clip.name} in ${layer.name}` : `a clip of ${layer.name}`, layer: layer.at, setting: null, items: [address] }
  }
  const found = resolve(project, catalogue, address)
  return found && { words: wordsOf(found), layer: found.layer, setting: found.at === found.layer ? null : found.at, items: [] }
}
