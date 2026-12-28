// Lets another program play and edit a project through this one's standard input and output.
#pragma once
#include <iosfwd>

namespace offscreen {

// Each line of `in` is a command in JSON, and gets one reply, in order:
//   {"do": "load", "project": {...}, "folder": "...", "seconds": 0}   opens a project, or replaces it while it plays
//   {"do": "set", "path": "boom/level_db", "value": -6}                glides one setting
//   {"do": "seek", "seconds": 12.5}
//   {"do": "render", "frames": 4800}                                   the next piece of sound
//   {"do": "check", "project": {...}, "folder": "..."}                 finds mistakes, and changes nothing
// The reply to "check" lists the layers with plugins in "bakes": their path, the key of their bake, its state ("ready",
// "old" or "missing") and the job that makes it (see plugin.h).
// A reply is the size of a JSON text, the text, the size of the sound and the sound. Sizes are 32-bit integers, and the
// sound is 32-bit float stereo at 48 kHz, all little-endian. A mistake is answered with {"error": "..."}.
int live(std::istream& in, std::ostream& out, int threads);

}  // namespace offscreen
