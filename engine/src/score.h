// The sequencer: turns the notes, patterns and controls of a project into moments in time.
#pragma once
#include <map>
#include "reading.h"
#include "sources.h"
#include "tempo.h"

namespace offscreen {

class Sequencer {
 public:
  explicit Sequencer(const Json& project);  // checks all patterns, also those that are not placed

  // Everything that a source plays, for a layer that starts at `start` seconds.
  void read(const Json& source, const std::string& at, double start, Score& score) const;

 private:
  struct Key { double beat, beats; float pitch, velocity; int placement = -1; };
  struct Movement { std::string id; std::vector<std::pair<double, float>> points; };  // beats and values
  struct Pattern { double beats; std::vector<Key> keys; std::vector<Movement> movements; };

  static Key key(const Json& note, const std::string& at);
  static std::vector<Movement> movements(const Json& list, const std::string& at);
  void place(const Json& placement, const std::string& at, double start, Score& score, std::vector<Key>& keys, std::vector<Movement>& all) const;

  Tempo tempo_;
  double length_;
  std::map<std::string, Pattern> patterns_;
};

Shape shapeOf(const Json& j, const std::string& at);  // "gain_db", "fade_in_s" and "fade_out_s"
bool isControl(const std::string& id);                    // "bend", "pressure" or "cc0" to "cc119"
float pitchOf(const Json& j, const std::string& at);  // 60, or a name such as "C4" or "F#3" or "Bb2"

}  // namespace offscreen
