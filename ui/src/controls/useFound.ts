import { useRef } from 'react'
import { isDeepStrictEqual as same } from '../core/same.ts'
import { useStudio } from '../core/useStudio.ts'
import { type Found, resolve } from '../sound/address.ts'

// What an address points at. It stays the same object until something about it changes.
export function useFound(at: string): Found | undefined {
  const last = useRef<Found | undefined>(undefined)
  return useStudio(({ project, catalogue }) => {
    const found = project && catalogue ? resolve(project, catalogue, at) : undefined, old = last.current
    if (old && found && old.value === found.value && same(old.spec, found.spec) && same(old.trail, found.trail)) return old
    return (last.current = found)
  })
}
