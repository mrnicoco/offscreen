# The Offscreen engine

It turns a project file into sound. A project is a JSON file: tracks that hold layers, which can hold more layers, with effects on any of them. The engine needs a C++20 compiler and CMake, and has no other dependency than a JSON library.

```sh
cmake -S engine -B build && cmake --build build -j
ctest --test-dir build --output-on-failure
build/offscreen render engine/examples/orbit-ring.json ring.wav --stems stems
```

`offscreen help` lists the commands. `offscreen catalogue` prints every source, effect and modulator with its settings, ranges and units, for the Studio and the MCP server to use.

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
- **Modulators** are `lfo`, `envelope` (once, or on `every_note`) and `follow`, which tracks how loud another track is.
- **Times inside a layer** count from the start of that layer, so moving it moves its notes, curves and LFOs too.
- **Clips** place the same sound at several moments. They share all settings, and each clip can choose which layers play.
- **Notes** are placed in seconds (`start`, `length`) or in beats (`beat`, `beats`).
- **Addresses** are the ids from the outside in: `boom/body/compressor/threshold_db/wobble/rate_hz`. An item without an id is called by its type, and a send by `to-` and its target.

Mistakes are refused with the address of the problem and the values that are allowed.

## Order inside a layer

Source and children, then inserts from top to bottom, then level and pan, then the sends and the parent. A send with `before_fader` leaves before the level. Paths with different delays are lined up automatically, and so are side chains and `follow`. Tracks that listen to each other in a circle are refused.

## What it guarantees

- The same build and project give the same samples, whatever the block size and the number of processor cores.
- Starting in the middle matches the full render. Settings, notes and recordings jump to the right moment, and only the last seconds before it are calculated, so that echoes and reverbs can fill.
- `Studio` keeps playing while the project changes. `set` glides one value. `replace` and `seek` crossfade over 10 ms.

`Engine` and `Studio` share the work between cores, but accept one caller at a time. Settings are recalculated every 16 samples (0.33 ms), so events start on that grid.

An LFO whose own speed moves can't jump, and neither can a note whose pitch it bends. Their past is stepped through instead: about 1.3 s for 50 such layers, 3 minutes into a film, on 4 cores.

## Not there yet

Plugin tracks, reading formats other than WAV and surround sound.
