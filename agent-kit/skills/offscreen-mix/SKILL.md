---
name: offscreen-mix
description: Balance, analyse and finish a mix in Offscreen by measurement. Use it when an Offscreen project sounds muddy, flat, thin, too quiet or unbalanced, when a part is buried, to review or improve a piece, to compare versions, or for the final loudness.
---

# Mixing in Offscreen by measurement

Read `offscreen-studio` first if you have not worked in this studio yet. You can't hear, so work in this order: measure, name the problem, make the smallest change, measure again.

## 1. Measure

1. Name the sections from the markers, the placements or the person, with their times in seconds.
2. `measure_tracks` with these sections. Keep this table as "before".
3. `render` the whole mix with `spectrogram`, 19 seconds or less, once in a quiet and once in the fullest section.
4. `render` single tracks with `spectrogram` only where the table or the picture shows a problem.

For work on a finished piece, use `copy_project` first and correct the copy.

## 2. Find the problem

These are starting points, not laws. Style and the person's wishes come first.

| Seen | Likely problem | Try first |
| --- | --- | --- |
| The lead is less than 3 dB above the next pitched part | It is hard to follow | Lower the others in that section with a curve |
| A part is more than 15 dB under the lead | It is masked, or not needed | Raise it, move it to another octave, or remove it |
| The climax is less than 3 dB above the section before | Flat dynamics | Lower the earlier sections, don't raise the climax |
| Several tracks are strong from 60 to 130 Hz at once | Muddy, no punch | Highpass all but one, or a `follow` that lowers the bass on each drum hit |
| Wide energy from 200 to 500 Hz in many tracks | Boxy | An equaliser band of -2 to -4 dB on the pads and strings |
| Little above 5 kHz in the fullest section | Dull | Open the cutoff of one bright part, not of all |
| Harmonics fill everything from 2 to 5 kHz | Harsh | Lower the cutoff of the brightest part by a third |
| The mix peaks at the ceiling through whole sections | The limiter flattens it | Lower all tracks by the same amount |
| Bus `hall` is close to the level of the lead | Everything is far away | Lower the sends, starting with the low instruments |

A `follow` that makes room, on the level of the bass: `{ "id": "duck", "type": "follow", "track": "percussion", "floor_db": -30, "full_db": -10, "attack_ms": 5, "release_ms": 180, "depth": -3 }`.

## 3. Correct

- Change levels first, then registers and arrangement, then filters and equalisers, and dynamics effects last. Many mix problems are notes in the wrong octave.
- Lower what hides a part before you raise the part.
- For one section only, use a curve on `level_db`. Its times are seconds from the start of the layer, and its values are added to the level.
- Make one edit for each problem, with a label that names it, so that the person can undo one and keep the others.

## 4. Compare and finish

1. Measure the same sections again, and compare with "before". Look for new problems too.
2. Keep the limiter last on the master. If the mix has the right loudness only because the limiter works all the time, lower the tracks.
3. Ask where the sound goes if a target matters. Without one, don't push the loudness: around -20 to -16 LUFS leaves music for film its dynamics. The peak that Offscreen gives is that of the samples, not the true peak, so keep the ceiling at -1 dB or lower.
4. If old and new differ by more than 1 LUFS, say so, because the louder one seems better.

## 5. For headphones, if the person wants it

- Finish the stereo mix first. Then set `azimuth_deg`, `elevation_deg`, `distance_m` and `width_deg` on tracks, groups and buses. They change nothing in stereo.
- Keep dialogue, bass and the main beat in front. Place what surrounds the scene, and move only what moves in the picture.
- Left is positive: 90 is on the left, -90 on the right, 180 behind. `read_format` explains groups.
- Give a reverb bus a width of about 220, so that the room is around the person.
- Render with `headphones`, and compare its loudness and peak with the stereo mix. Whether a sound seems to be behind or above differs from person to person, so ask them to listen with headphones.

## Report

Give both links, then a short table: the problem, the number before, the number after. Then name what only an ear can judge, such as whether the brass is too aggressive, and any weakness that mixing can't solve, such as a theme that repeats without change.
