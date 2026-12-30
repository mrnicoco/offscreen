---
name: offscreen-compose
description: Compose and arrange music in Offscreen, from a theme to a full cue for a film. Use it to write or change melodies, chords, bass, drums or orchestration in an Offscreen project, or to add an instrument, recorded or with the built-in synths. It holds 15 measured synths.
---

# Composing in Offscreen

Read `offscreen-studio` first if you have not worked in this studio yet.

## 1. Settle the plan

From the request and the project, decide these before you write notes. Ask only if the answer changes the piece and you can't find it.

- **Purpose:** what the scene should make people feel, and where the picture needs an accent. Read the `markers` of the project.
- **Form:** sections with their bars and seconds, and how intense each is from 1 to 10. Only one section is a 10.
- **Tempo and key:** seconds = beats x 60 / bpm. Choose a tempo that puts bar lines near the important moments. Add small corrections with the `tempo` list.
- **Motif:** one short idea of 2 to 4 bars with a rhythm that people can recognise when it is tapped. Avoid notes that all have the same length.

## 2. Write patterns

Use `write_pattern`, one pattern for each musical idea. One line is one voice:

```
"A3:1@.55 D4:2.5@.7 r:.5 | D4:1 A4:3@.8 |"
"[D3 F3 A3]:4@.6 | [Bb2 D3 F3]:4 |"
```

- Length is in beats and velocity goes to 1. Both stay until you write another. C4 is MIDI note 60.
- Write `|` at the end of each bar. It is checked and finds counting mistakes.
- For drums, give the address of the drum track in `drums` and write pads by their id: `"boom:4 | taiko-low:1.5 taiko-low:.5 taiko-high:2 |"`.
- Velocities make a phrase: rise to its highest or longest note, and fall after it.
- Read existing music with `read_pattern` before you change it.

Place a pattern with `edit_project`, in `<track>/source/placements`: `{ "id": "a1", "pattern": "theme", "beat": 16, "transpose": 2, "velocity": 0.85 }`. Placements share the notes, so a change of the pattern changes all of them. For a variation, write a second pattern.

## 3. Choose instruments

For an acoustic instrument, look into the library first: `list_instruments` shows recorded ones with their range and the keys that switch their ways to play, and `add_instrument` puts one on a track. Notes outside the range are silent. Write a switch as a short note just before the first note that needs it, on its own voice: `"D2:.25 r:3.75 |"`. Measure each one, because their levels differ. If an instrument is missing, `list_instruments` with `free` shows a free orchestra, and `bring_instrument` puts one into the library. Call it again until it says that the instrument is there. Bring only what the piece needs, one way to play at a time, because a render on Cloudflare takes at most 60 MB of recordings.

[references/instruments.json](references/instruments.json) has one ready track on each line: horns, trumpets, low-brass, strings, short-strings, violins, basses, choir, flute, harp, warm-pad, glass, pulse-bass, lead and percussion. Each has its range and use. Read only the lines you need:

```sh
grep -E '^"(horns|strings)"' references/instruments.json
```

- Add the `track` object to `tracks`, with your placements or notes in its `source`.
- Their levels are set so that each plays about -20 LUFS on its own, with one note at a time in the middle of its range at velocity 0.8. A chord of three or four notes is 3 to 5 dB louder. Together at these levels they are too loud, so begin with these changes to `level_db`, and then measure:

| Role | Change |
| --- | --- |
| Lead | -3 dB |
| Drums | -3 dB |
| Bass | -5 dB |
| Movement: ostinato, arpeggio | -8 dB |
| Chords | -11 dB |

- They are synths. Say so if the person expects a recorded orchestra, and offer the library, the free orchestra or their VST plugins.
- Put one shared reverb on a bus and send to it: `{ "id": "hall", "kind": "bus", "inserts": [{ "type": "reverb", "decay_s": 3, "low_cut_hz": 160 }] }`. Near instruments send about -14 dB, far ones about -5 dB, and basses little or nothing.

## 4. Arrange

- **Roles:** at each moment, have one lead, one bass, one harmony and one movement. If two parts share a role and a register, move one by an octave or leave it out.
- **Low notes:** below C3, use single notes or octaves, not close chords.
- **Growth:** add instruments, registers and shorter notes step by step. Keep something back for the climax, such as the low drums or the high violins.
- **Repeats:** when a theme comes back, change at least one thing that people notice: the harmony, a second voice, the rhythm of the accompaniment, or its ending.
- **Breath:** a short silence or a thin bar before a big entrance makes it larger than more volume does.
- **Endings:** leave room in `length_seconds` for the last reverb.

## 5. Check

1. `measure_tracks` with your sections. Do the levels follow the intensity you planned? Is the lead the loudest pitched part?
2. `render` each new instrument once with `analysis`, around one long note, to check its octave. An instrument with an oscillator an octave below (horns, low-brass, short-strings, warm-pad, pulse-bass, lead) reads as -1200 cents, and that is right.
3. Balance it with `offscreen-mix`, render the whole piece, and give the link with a short table of the sections.
