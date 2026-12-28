// The sound of plugins that run on another computer. That computer plays the notes ahead of time into a recording,
// a "bake". A bake is named after everything that shapes its sound, so an edit, an undo or a move finds the right one
// by itself: "baked/<key>.wav" in the folder of the project. "baked/index.json" tells which bake each layer had last.
#pragma once
#include "reading.h"
#include "sources.h"
#include "tempo.h"

namespace offscreen {

struct Plugin : Source, Score {
  struct Chained {
    std::string id, uid, state;       // the class of the plugin, and the file with its sound
    bool bypassed = false;
    std::vector<std::pair<std::string, std::unique_ptr<Setting>>> parameters;  // by their number, from 0 to 1
    std::vector<std::string> written;  // each parameter as in the project
  };
  enum class State { ready, old, missing };

  std::vector<Chained> chain;         // an instrument or a recording, then effects
  std::string input;                  // the recording, if there is one
  std::shared_ptr<const Recording> recording;
  double tail = 4, bendRange = 2;     // seconds after the last note, and semitones
  int turn = 1;                       // another number bakes again
  std::string path, key;
  Json job;                           // what the other computer has to play. Times count from the start of the layer
  State state = State::missing;

  // Works out the job and its key, and opens the bake.
  void prepare(const std::string& folder, const Tempo& tempo, double start);

  void visit(const Visit&) override {}
  bool run(double t, float* l, float* r) override { return state != State::missing && player_.run(t, l, r); }
  void skip(int64_t tick, int64_t count) override { if (state != State::missing) player_.skip(tick, count); }
  void restart() override { player_.restart(); }

 private:
  Player player_;
};

std::shared_ptr<const Recording> recordingAt(const std::string& path);  // shared, so an edit does not read the file again

}  // namespace offscreen
