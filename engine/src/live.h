// Lets another program play and edit a project: through standard input and output, or inside a web page.
#pragma once
#include <iosfwd>
#include "engine.h"

namespace offscreen {

// The commands:
//   {"do": "load", "project": {...}, "folder": "...", "seconds": 0}   opens a project, or replaces it while it plays.
//                                                                     "alone": "music/strings" hears only that track, group,
//                                                                     bus or layer: after its level and pan, before the master.
//                                                                     "listen": "headphones" puts the tracks around the head
//   {"do": "notes", "project": {...}, "folder": "...", "alone": "..."}  the "notes" that are heard, without drums:
//                                                                     [start, length, pitch], in seconds from the start
//   {"do": "set", "path": "boom/level_db", "value": -6}               glides one setting
//   {"do": "seek", "seconds": 12.5}
//   {"do": "loop", "from": 4, "to": 8}                                repeats a part without a gap. Without times it ends
//   {"do": "render", "frames": 4800}                                  the next piece of sound
//   {"do": "sound", "at": "drums/kick", "pitch": 36, "velocity": 0.8, "seconds": 2}
//                                                                     one drum pad, key or layer by itself. In a sampler
//                                                                     "strings/source/long" is one group and
//                                                                     "strings/source/long/a3" one recording
//   {"do": "waveform", "at": "boom/body"}                             the peaks of a layer, 100 per second, from 0 to 1
// "sound" and "waveform" take the project that is open, or a "project" of their own.
//   {"do": "check", "project": {...}, "folder": "..."}                finds mistakes, and changes nothing
//   {"do": "catalogue"}
//   {"do": "import-midi", "project": {...}, "name": "...", "seconds": 0, "own_tempo": false, "track": "..."}
//                                                                     takes the file as data, or its "file" name, and
//                                                                     answers with the "ops" of an edit and "remarks"
//   {"do": "export-midi", "project": {...}, "track": "...", "pattern": "..."}  answers with the file as data
//   {"do": "give", "name": "recordings/a.wav"}                        a file for a program without a disk, as data
//   {"do": "give", "name": "...", "frames": 96000, "rate": 48000}     only its length, which is enough for "check"
//   {"do": "give", "names": ["...", "..."]}                          tells that these files exist, without their sound
//   {"do": "files", "project": {...}, "folder": "...", "alone": "..."}  the "files" with recordings that are heard, as the
//                                                                     project calls them. With "at", "pitch", "velocity" and
//                                                                     "seconds" those of one "sound". A sampler only needs
//                                                                     the recordings that its notes play
//   {"do": "forget", "name": "..."}
//   {"do": "piece", "layer": "strings/source", "from": 48000, "frames": 9600}
//                                                                     a part of the sound of a plugin layer that has no
//                                                                     bake yet, as data, or nothing for silence. It counts
//                                                                     in samples from the start of the layer. Without
//                                                                     "frames" all its pieces go away
//
// Sound is 32-bit float stereo at 48 kHz, little-endian. The reply to "render" holds the peaks of each layer in dB and the
// "reductions" of the compressors and limiters. The reply to "check" lists the layers with plugins in "bakes": their path,
// the key of their bake, its state ("ready", "old" or "missing") and the job that makes it (see plugin.h). Layers that are
// "ready" come without their job, unless the command has "jobs": true.
class Session {
 public:
  explicit Session(int threads = 0) : threads_(threads) {}
  Json ask(const Json& command, const std::string& data, std::string& out);  // throws what is wrong

 private:
  const Json& projectOf(const Json& command) const;
  int threads_;
  std::unique_ptr<Studio> studio_;
  std::string folder_ = ".", alone_;
  std::map<std::string, Json> drawn_;  // waveforms
};

// Each line of `in` is a command. If it comes with data, "bytes" tells its size, and the data follows the line.
// Each command gets one reply, in order: the size of a JSON text, the text, the size of the data and
// the data. Sizes are 32-bit integers. A mistake is answered with {"error": "..."}.
int live(std::istream& in, std::ostream& out, int threads);

}  // namespace offscreen
