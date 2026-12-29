import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Project } from '../core/types.ts'
import { tracksOf, understand } from './words.ts'

const project = { offscreen: 1, length_seconds: 90, tracks: [
  { id: 'boom', name: 'Grondement' }, { id: 'music', name: 'Musique', children: [{ id: 'strings', name: 'Cordes' }, { id: 'brass', name: 'Cuivres' }] }, { id: 'a', name: 'Vent' }, { id: 'b', name: 'Vent' },
] } as Project
const tracks = tracksOf(project), hear = (s: string) => understand(s, tracks)

test('the fixed commands', () => {
  assert.deepEqual(tracks.map(t => t.address), ['boom', 'music', 'music/strings', 'music/brass', 'a', 'b'])
  assert.deepEqual(hear('Stop.'), { do: 'stop' })
  assert.deepEqual(hear('Arrête'), { do: 'stop' })
  assert.deepEqual(hear('Annule la dernière modification'), { do: 'undo' })
  assert.deepEqual(hear('Fais-moi comparer'), { do: 'compare' })
  assert.deepEqual(hear('avant puis après'), { do: 'compare' })
  assert.deepEqual(hear('Avant'), { do: 'version', which: 'before' })
  assert.deepEqual(hear('version B'), { do: 'version', which: 'after' })
  assert.deepEqual(hear('version A'), { do: 'version', which: 'before' })
  assert.deepEqual(hear('Encore une fois !'), { do: 'again' })
})

test('levels', () => {
  assert.deepEqual(hear('Baisse les cuivres de 2 dB'), { do: 'level', at: 'music/brass', name: 'Cuivres', by: -2 })
  assert.deepEqual(hear('Monte le grondement de trois décibels'), { do: 'level', at: 'boom', name: 'Grondement', by: 3 })
  assert.deepEqual(hear('Monte les cordes d’un décibel'), { do: 'level', at: 'music/strings', name: 'Cordes', by: 1 })
  assert.deepEqual(hear('Baisse la musique de 1,5 dB'), { do: 'level', at: 'music', name: 'Musique', by: -1.5 })
  assert.deepEqual(hear('Baisse la musique de un et demi décibel'), undefined)
  assert.equal(hear('Baisse le vent de 2 dB'), undefined)       // two tracks have this name
  assert.deepEqual(understand('Baisse les cuivres de 2 dB', [{ address: 'x', name: 'Brass' }, { address: 'y', name: 'Bass' }]), { do: 'level', at: 'x', name: 'Brass', by: -2 })
  assert.deepEqual(understand('Monte la basse de 2 dB', [{ address: 'x', name: 'Brass' }, { address: 'y', name: 'Bass' }]), { do: 'level', at: 'y', name: 'Bass', by: 2 })
  assert.equal(hear('Baisse un peu les cuivres'), undefined)
  assert.equal(hear('Baisse les cuivres de 60 dB'), undefined)
})

test('listening', () => {
  assert.deepEqual(hear('Joue'), { do: 'play' })
  assert.deepEqual(hear('Joue de 10 à 20 secondes'), { do: 'play', from: 10, to: 20 })
  assert.deepEqual(hear('Fais-moi écouter à partir de vingt et une secondes'), { do: 'play', from: 21 })
  assert.deepEqual(hear('Joue à partir d’une minute vingt'), undefined)
  assert.deepEqual(hear('Joue à partir de une minute vingt'), { do: 'play', from: 80 })
  assert.deepEqual(hear('Joue de 1:05 à 1:20'), { do: 'play', from: 65, to: 80 })
  assert.deepEqual(hear('Joue le début'), { do: 'play', from: 0 })
  assert.deepEqual(hear('Joue seulement les cordes'), { do: 'play', solo: ['music/strings'] })
  assert.deepEqual(hear('Joue les cordes seules de 10 à 15'), { do: 'play', from: 10, to: 15, solo: ['music/strings'] })
  assert.deepEqual(hear('Joue de 5 à 12 sans la musique'), { do: 'play', from: 5, to: 12, mute: ['music'] })
  assert.equal(hear('Joue le moment où l’anneau explose'), undefined)
  assert.equal(hear('Joue de 20 à 10'), undefined)
})

test('notes, and what goes to Claude', () => {
  assert.deepEqual(hear('Note que la transition est trop sèche'), { do: 'note', text: 'la transition est trop sèche' })
  assert.deepEqual(hear('Prends une note : revoir le boom'), { do: 'note', text: 'revoir le boom' })
  assert.equal(hear('Rends le grondement plus sombre'), undefined)
  assert.equal(hear('Annule la réverbe sur les cordes'), undefined)
})
