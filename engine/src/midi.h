// Reads MIDI files into editable tracks, and writes the notes of a project to a MIDI file.
#pragma once
#include "engine.h"

namespace offscreen {

struct MidiFile {
  Json tempo, signatures, patterns, tracks;  // as they are written in a project
  double beats = 0;                          // whole bars until the last note has ended
  std::vector<std::string> remarks;          // what a person should know about the import
};

MidiFile readMidi(const std::string& path);

Json newProject(const MidiFile& midi, const std::string& name);

// Adds the tracks as a group that starts at `seconds`. The notes follow the tempo of the project,
// or sound exactly as in the file if `ownTempo` is true.
Json addMidi(Json project, const MidiFile& midi, const std::string& name, double seconds, bool ownTempo);

// Writes every synth that is heard. Returns remarks about what MIDI could not hold.
std::vector<std::string> writeMidi(const std::string& path, const Json& project, const std::string& folder);

}  // namespace offscreen
