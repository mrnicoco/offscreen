---
name: offscreen-sound-effects
description: Design sound effects and atmospheres in Offscreen and place them on the picture. Use it for impacts, risers, whooshes, drones, interface sounds, motors, wind or any sound that belongs to a moment of a film, in an Offscreen project. It holds 9 measured recipes.
---

# Sound effects in Offscreen

Read `offscreen-studio` first if you have not worked in this studio yet.

## 1. Describe the sound before you build it

Write down four things, from the request or the picture:

- **Source:** what makes the sound, how large and how far away it is.
- **Shape:** how it begins, how long it lasts and how it ends.
- **Frequencies:** what it needs in the lows (weight), the middle (character) and the highs (nearness).
- **Moment:** the exact time of its accent.

Follow the rules of the film. If the person wants no realistic sound in space, for example, use low vibrations and music there.

## 2. Build it in layers

Make one track for each effect, with a child layer for each job:

| Layer | Job | Usually |
| --- | --- | --- |
| Transient | tells when it happens | noise of 5 to 50 ms, or a very fast fall in pitch |
| Body | tells what it is | tone or filtered noise, 80 Hz to 2 kHz |
| Sub | weight | sine from 30 to 60 Hz |
| Tail | space and size | noise that fades, or a send to a reverb |

Movement makes a sound alive: a curve on `hz` or `cutoff_hz`, a `drift` LFO, or a `signal` modulator that follows something measured in the picture.

[references/effects.json](references/effects.json) has one ready track on each line: impact, riser, whoosh, sub-drone, blip, hum, spark, wind and servo. Read only the lines you need, and change them for the scene:

```sh
grep -E '^"(impact|riser)"' references/effects.json
```

Each peaks at about -6 dB on its own. `sub-drone`, `hum` and `wind` never stop by themselves, so give their clips a `length` and fades.

## 3. Place it

- Read `markers` for the moments. From a frame: seconds = frame / `fps`. One frame at 24 fps lasts 42 ms.
- Use `clips` to play the same effect at several moments: `{ "id": "door", "start": 12.5, "gain_db": -3 }`. All clips share the settings.
- `start` is where the sound begins, and that is often not where it is loudest. A riser of 4 s that must end on a cut at 20 s starts at 16 s. Whoosh is loudest 0.6 s after its start.
- For repeated sounds such as steps, make two or three variations. The same sound again and again is noticed at once.

## 4. Check

- `render` the track with `spectrogram` around the effect. See whether the accent is on the right time and each layer is where you planned it.
- `analysis` gives the attack in ms. A hit has less than about 10 ms.
- Put a highpass of 30 Hz or more on what has no use for the lowest octave, and keep only one sub at a time. Two subs at once pulse or cancel each other.
- Small speakers don't play below about 100 Hz. An effect that matters also needs something in the middle: add a `saturator` to the body.
- Compare with the music in the same seconds, with `measure_tracks`.
