# The Offscreen engine

It turns a project file into sound. A project is a JSON file: tracks that hold layers, which can hold more layers, with effects on any of them. The engine needs a C++20 compiler and CMake, and has no other dependency than a JSON library.

```sh
cmake -S engine -B build && cmake --build build -j
ctest --test-dir build --output-on-failure
build/offscreen render engine/examples/orbit-ring.json ring.wav --stems stems
```

`offscreen help` lists the commands. `offscreen catalogue` prints every source, effect and modulator with its settings, ranges and units, for the interface and the server to use. `offscreen live` lets another program play and edit a project: it reads one JSON command per line and answers with sound (see `src/live.h`).

## A project

```json
{
  "offscreen": 1, "length_seconds": 8, "tempo": [{ "beat": 0, "bpm": 96 }],
  "master": { "inserts": [{ "type": "limiter" }] },
  "tracks": [
    { "id": "boom", "clips": [{ "id": "first", "start": 1 }, { "id": "second", "start": 5, "layers": ["body"] }],
      "children": [
        { "id": "body", "source": { "type": "tone", "hz": 45, "decay_s": 1.5 },
          "inserts": [{ "type": "compressor", "threshold_db": { "value": -22, "modulators": [{ "id": "wobble", "type": "lfo", "rate_hz": 3, "depth": 10 }] } }] },
        { "id": "air", "start": 0.05, "source": { "type": "noise", "decay_s": 0.8 }, "level_db": -14 }
      ],
      "sends": [{ "to": "hall", "level_db": -12 }] },
    { "id": "hall", "kind": "bus", "inserts": [{ "type": "reverb", "decay_s": 3 }] }
  ]
}
```

- **Every setting** is a number, or an object with a `value`, a `curve` and `modulators`. The three are added together. The settings of a modulator work the same way, at any depth.
- **Curves** are lists of `[seconds, offset]`. A third item, `"hold"` or `"smooth"`, says how to reach the next point.
- **Modulators** are `lfo`, `envelope` (once, or on `every_note`), `follow`, which tracks how loud another track is, and `signal`, which follows a signal of the film. `"bypass": true` switches one off.
- **An LFO** has a `rate_hz`, or turns once `every_beats` or `every_frames` of the film, counted from its layer. `fade_in_s` lets it start slowly.
- **Times inside a layer** count from the start of that layer, so moving it moves its notes, curves and LFOs too.
- **Clips** place the same sound at several moments. They share all settings, and each clip can choose which layers play. A clip can also have an `offset` into the sound, a `length`, a `gain_db` and fades.
- **Addresses** are the ids from the outside in: `boom/body/compressor/threshold_db/wobble/rate_hz`. An item without an id is called by its type, and a send by `to-` and its target.

### The film

```json
{
  "fps": 24, "film": { "file": "film/scene.mp4", "offset_s": 0 },
  "signals": [{ "id": "light", "name": "Light in the window", "rate": 24, "values": [0.1, 0.1, 0.4, 0.9] }],
  "markers": [{ "id": "door", "at_seconds": 12.5, "name": "The door opens", "kind": "cue" }],
  "comments": [{ "id": "c1", "at_seconds": 12.5, "address": "boom", "text": "Too early?", "by": "You" }]
}
```

- **Signals** are measured from the picture: one value for each moment, `rate` times a second from the start of the film, with straight lines between them. A `signal` modulator goes from 0 at `floor` to `depth` at `full`, and `smooth_ms` evens it out: `{ "type": "signal", "signal": "light", "floor": 0.1, "full": 0.9, "depth": 12 }`.
- **Markers** are a `scene` or a `cue`. Markers, comments and the film itself make no sound, so the engine only keeps them.

Mistakes are refused with the address of the problem and the values that are allowed.

## Notes, patterns and drums

A beat is a quarter note. `examples/patterns.json` shows all of this together.

```json
{
  "signatures": [{ "beat": 0, "beats": 4, "unit": 4 }],
  "patterns": [{ "id": "beat", "beats": 4, "notes": [{ "beat": 0, "beats": 0.25, "pitch": 36, "velocity": 0.9 }],
                 "controls": [{ "id": "cc1", "points": [[0, 0.2], [2, 0.8]] }] }],
  "tracks": [{ "id": "drums",
    "source": { "type": "drums", "placements": [{ "id": "verse", "pattern": "beat", "beat": 8, "beats": 16 }] },
    "children": [{ "id": "kick", "key": 36, "source": { "type": "tone", "hz": 48, "decay_s": 0.5 } }] }]
}
```

- **Patterns** belong to the project. A synth or a drum track places them, and an edit of the pattern changes all placements.
- **Placements** have a `beat` and a length in `beats`. If the length is longer than the pattern, the pattern repeats. They can also hold `offset` (in beats), `transpose`, `velocity` (a multiplier), `gain_db`, `fade_in_s`, `fade_out_s`, `mute`, and `layers` to choose drum pads.
- **Notes** can also sit directly in a source, in beats or in seconds (`start`, `length`).
- **Drum pads** are ordinary layers with a `key`, the pitch that hits them. A pad plays its sound to the end. A hit cuts the other pads of the same `choke` group, and a `gated` pad stops with its note. Up to 16 hits of a pad overlap. `offscreen catalogue` includes a kit to start from.
- **Controls** are what a player moves: `bend` in semitones, `pressure` and `cc0` to `cc119` from 0 to 1. The synth reacts to the bend, volume (7), pan (10), expression (11) and the pedal (64). The others are kept for plugins and MIDI files.

## Samplers

A `sampler` source plays recordings over the keys, with notes and patterns like a synth. Its `groups` hold `zones`, one for each recording.

```json
{ "id": "violin", "source": { "type": "sampler", "voicing": "legato", "switch": "C2",
    "placements": [{ "pattern": "theme", "beat": 0 }],
    "groups": [
      { "id": "long", "switch": "C2", "release_s": 0.4, "dynamics": "cc1",
        "cutoff_hz": { "value": 4000, "modulators": [{ "type": "velocity", "depth": 2 }] }, "filter": "lowpass",
        "zones": [
          { "id": "g3-soft", "file": "library/my-violin/g3-p.wav", "root": "G3", "keys": ["F#3", "A3"], "velocities": [0, 0.5],
            "loop": { "from": 44100, "to": 132300, "crossfade": 4410 } },
          { "id": "g3-loud", "file": "library/my-violin/g3-f.wav", "root": "G3", "keys": ["F#3", "A3"], "velocities": [0.5, 1] }
        ] },
      { "id": "plucked", "switch": "D2", "one_shot": true, "zones": [{ "id": "g3-1", "file": "recordings/pluck.wav", "root": "G3", "round": 1 }] },
      { "id": "lift", "play_on": "release", "zones": [{ "id": "noise", "file": "recordings/lift.wav" }] }
    ] } }
```

- **Zones** have a `file`, the `root` that it was played at, and the `keys` and `velocities` that they answer to. `key_fades` and `velocity_fades` say how many keys, or how much velocity, a zone fades over at both ends, so that neighbours can blend. `tune`, `level_db`, `pan` and `reverse` change one recording. `start`, `end` and the `loop` count its samples. A loop can also `alternate` between forwards and backwards, or play `until_release`. `beats` is the length of a recording that has to follow the tempo.
- **Takes** of the same note have a `round` from 1 on. They play in turn, or with `"rounds": "random"` in any order that does not repeat one. The order is the same in each render.
- **Groups** have the envelope, the filter and the level of their zones, and all of it moves like any setting. `play_on` says when they sound: `press`, `first` and `legato` for the notes that begin a phrase or are tied, `release`, `pedal_down` and `pedal_up`. `one_shot` plays to the end, `choke` cuts the other groups of the same name, and `voices` limits how many sound together.
- **Keys that switch:** groups with a `switch` only play after that key, which itself is silent. The `switch` of the source is the one to begin with.
- **`dynamics`** names a control, such as `cc1`: the wheel then chooses between the layers of velocity and blends them, also while a note is held.
- **`mode`** is `resample`, in which higher notes are shorter as on a tape, `tone`, which keeps the length, for a single voice, or `texture`, which plays grains of `grain_ms`. In the last two, `speed` changes the time without the pitch.
- **Modulators inside a group** can go by the note: `velocity`, `key` (its distance from the `centre`), `random`, and an `lfo` or `envelope` with `every_note`. `control` follows the wheel, and works in every layer that has notes.
- **`voicing`** is `poly`, `mono` or `legato`. With `glide_s` the pitch slides from note to note. In `legato`, a tied note takes over in `legato_fade_s` and skips `legato_skip_s` of its recording, unless a group plays the ties.

The choice of recordings is made before anything sounds, so a render is always the same, and only the recordings that some note plays are loaded. `library/<pack>/<sound>.wav` is looked for in the folder of the project, and then beside it, where all projects share it. `offscreen catalogue` lists the settings of a group under `sampler_group`.

## Plugins of another computer

A `plugin` source plays VST 3 plugins that run on another computer. That computer plays the notes ahead of time and sends back a recording, a bake, so the project also plays when it is off.

```json
{ "id": "strings", "source": { "type": "plugin", "tail_s": 4,
    "plugins": [
      { "id": "synth", "name": "Surge XT", "plugin": "56534753786C6173757267652078742E", "state": "plugins/3f2a.vstpreset",
        "parameters": { "48": 0.7, "112": { "value": 0.3, "modulators": [{ "type": "lfo", "rate_hz": 0.2, "depth": 0.2 }] } } },
      { "id": "chorus", "plugin": "0123456789ABCDEF0123456789ABCDEF" }
    ],
    "placements": [{ "pattern": "theme", "beat": 0 }] } }
```

- **`plugins`** is an instrument, then the effects behind it. With a `file`, the recording plays through the effects instead. `plugin` is the class of the plugin, and `state` a `.vstpreset` file in the folder of the project. A state file never changes: another sound is another file.
- **Parameters** go by their number, from 0 to 1. They move like any setting, but can't follow another track.
- **Notes, patterns and controls** work as on a synth. A placement can't have a gain or fades. `bend_range` is the range of the pitch wheel in semitones, 2 by default, and `take` bakes again when it changes.
- **Bakes** are `baked/<key>.wav`. The key comes from everything that shapes the sound, and nothing else: moving or mixing the layer keeps its bake, and undoing an edit finds the bake from before. `baked/index.json` holds the last key of each layer, `{"strings/source": "<key>"}`. That bake plays until the new one arrives.

`offscreen jobs` lists the layers with their key, their state (`ready`, `old` or `missing`) and the job for the other computer:

| In a job | |
| --- | --- |
| `seconds`, `ends` | The length to play with the tail, and the end of the last note. Silence at the end can be cut |
| `tempo` | `[beat, bpm]`, from the start of the layer, which is second 0 and beat 0 |
| `input` | The recording that goes into the first plugin, if any |
| `chain` | The plugins, with their `state` and `parameters`: `[second, value]` with straight lines in between |
| `notes` | `[start, length, length with the pedal, pitch, velocity]`. A pitch can lie between two keys |
| `controls` | `bend`, `pressure` and `cc0` to `cc119`, from 0 to 1. A value holds until the next one, and `bend` rests at 0.5 |
| `channel`, `take` | The MIDI channel from 1 to 16, and the take |

## MIDI files

```sh
build/offscreen import-midi song.mid song.json                                # a new project
build/offscreen import-midi cue.mid film.json --into film.json --at 42.5      # or a group in a project
build/offscreen export-midi film.json film.mid
```

An import makes one track and one pattern for each track and channel, with the tempo, time signatures and controls. Channel 10 becomes a drum track. Added to a project, the notes follow its tempo, unless `--own-tempo` keeps the timing of the file. Lyrics, markers and SysEx messages are not kept, and neither are changes of instrument inside a track.

An export writes the notes that are not muted, with the repeats written out. MIDI holds no sound, so effects, fades and the settings of a synth stay behind.

## In a web page

`wasm/build.sh` compiles the engine to WebAssembly with Emscripten, into `wasm/dist` (0.3 MB when compressed). It has no threads and no file system, and gives the same sound.

| | |
| --- | --- |
| `wasm/engine.ts` | The commands of `src/live.h` as one object, for a page, a worker, Node or Cloudflare |
| `browser/player.ts` | Plays a project in a page: play, seek, loop, hear a part alone, hear the places on headphones, turn knobs, strike single keys, draw waveforms, meters. The engine runs in the background, so the page stays smooth |

```sh
cd engine/wasm && OFFSCREEN_ENGINE=../../build/offscreen node --test     # compares it with the program
cd engine/browser && node --test                                         # compares what Chrome plays, needs Playwright
```

## Order inside a layer

Source and children, then inserts from top to bottom, then level and pan, then the sends and the parent. A send with `before_fader` leaves before the level. Paths with different delays are lined up automatically, and so are side chains and `follow`. Tracks that listen to each other in a circle are refused.

### Around the head, on headphones

A track, a group and a bus also have a place, which is heard in a render for headphones (`render --headphones`, or `"headphones": true` for Claude). The stereo mix leaves it out, so one project gives both.

| | |
| --- | --- |
| `azimuth_deg` | -180 to 180. 0 is in front, 90 on the left, -90 on the right and 180 behind |
| `elevation_deg` | -90 to 90. 0 is at the height of the ears, 90 above |
| `distance_m` | 0.5 to 50. At 2, where the loudspeakers would stand, a sound is as loud as in the mix, and twice as far is 6 dB softer. It doesn't change the reverb: send more to a bus for that |
| `width_deg` | 0 to 360, the angle between the left and the right of the sound. 0 is one point |

They are settings like any other, so curves, LFOs, `follow` and signals of the film move them. A curve that goes from 0 to 720 turns twice. Without a place, a track comes from 0° with a width of 60, which is the stereo mix on two loudspeakers. To surround someone with a hall, give its bus a width of 220 or so.

- **Groups** turn their tracks with them: the angles of a group are added to those of its tracks, and its distance counts as a multiple of 2 m. If no track inside has a place, the group is one sound with a width of its own. This is also so if the group has effects or receives sends, because its tracks are mixed by then, and their places don't count.
- **Layers inside a track** have no place. Make them tracks of a group for that.
- **The master** comes after: its effects and its limiter work on what the two ears hear. A widening effect there spoils the places.

## What it guarantees

- The same build and project give the same samples, whatever the block size and the number of processor cores.
- Starting in the middle matches the full render. Settings, notes and recordings jump to the right moment, and only the last seconds before it are calculated, so that echoes and reverbs can fill.
- `Studio` keeps playing while the project changes. `set` glides one value. `replace` and `seek` crossfade over 10 ms.

`Engine` and `Studio` share the work between cores, but accept one caller at a time. Settings are recalculated every 16 samples (0.33 ms), so events start on that grid.

An LFO whose own speed moves can't jump, and neither can a note whose pitch it bends. Their past is stepped through instead: about 1.3 s for 50 such layers, 3 minutes into a film, on 4 cores.

## Not there yet

Reading formats other than WAV, and files for surround loudspeakers or Dolby Atmos. Drum tracks ignore controls.
