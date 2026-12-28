// Reads MIDI files into editable tracks, and writes the notes of a project to a MIDI file.
#pragma once
#include "engine.h"

namespace offscreen {

struct MidiFile {
  Json tempo, signatures, patterns, tracks;  // as they are written in a project
  double beats = 0;                          // whole bars until the last note has ended
  std::vector<std::string> remarks;          // what a person should know about the import
};

MidiFile readMidi(const std::string& data);

Json newProject(const MidiFile& midi, const std::string& name);

// Adds the tracks as a group that starts at `seconds`. The notes follow the tempo of the project,
// or sound exactly as in the file if `ownTempo` is true.
Json addMidi(Json project, const MidiFile& midi, const std::string& name, double seconds, bool ownTempo);

// An import as the operations of an edit, which the server keeps in the history. With `track`, the notes become one
// pattern on that track. Otherwise they become new tracks, and an empty project also takes the tempo of the file.
struct MidiPlace { double seconds = 0; bool ownTempo = false; std::string track; };
Json midiEdit(const Json& project, const MidiFile& midi, const std::string& name, const MidiPlace& place);

// Every track that is heard, or only the one at `track` with all that is inside it. The notes of a project are also
// those of its pattern if `pattern` is not empty. The remarks tell what MIDI could not hold.
struct MidiOut { std::string data; std::vector<std::string> remarks; };
MidiOut writeMidi(const Json& project, const std::string& folder, const std::string& track = "", const std::string& pattern = "");

}  // namespace offscreen
