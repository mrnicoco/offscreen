// The sound of plugins that run on another computer. That computer plays the notes ahead of time into a recording,
// a "bake". A bake is named after everything that shapes its sound, so an edit, an undo or a move finds the right one
// by itself: "baked/<key>.wav" in the folder of the project. "baked/index.json" tells which bake each layer had last.
#pragma once
#include <array>
#include "reading.h"
#include "sources.h"
#include "tempo.h"

namespace offscreen {

// Pieces of a sound that is still being played by the other computer. They are heard instead of the bake where they exist.
class Preview {
 public:
  void put(int64_t from, const float* stereo, size_t frames);  // nullptr for silence
  void drop() { pages_.clear(); }
  bool covers(int64_t from, int64_t to) const { return has(from) && has(to - 1); }
  void add(int64_t from, float gainFrom, float gainTo, float* l, float* r) const;  // one tick

 private:
  static constexpr int64_t kPage = 9600;
  struct Page { std::array<float, 2 * kPage> sound {}; std::array<bool, kPage> known {}; };
  bool has(int64_t i) const { auto p = pages_.find(i / kPage); return i >= 0 && p != pages_.end() && p->second.known[size_t(i % kPage)]; }
  std::map<int64_t, Page> pages_;
};
// The one of a layer, by its folder and path. It stays the same while the project changes.
std::shared_ptr<Preview> previewAt(const std::string& name);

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
  bool run(double t, float* l, float* r) override;
  void skip(int64_t tick, int64_t count) override { if (state != State::missing) player_.skip(tick, count); }
  void restart() override { player_.restart(), shown_ = -1; }

 private:
  Player player_;
  std::shared_ptr<Preview> preview_;
  float shown_ = -1;                  // how much of the preview is heard, from 0 to 1. Below 0 at the start
};

}  // namespace offscreen
