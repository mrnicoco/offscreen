// Plays a job of the engine (engine/README.md, "Plugins of another computer") through its plugins, from any moment.
#pragma once
#include "live.h"
#include "plugin.h"

namespace offscreen {

struct Recording { std::vector<float> left, right; };  // 48 kHz
Recording readWav(const std::string& path);

class Player {
 public:
  using Chain = std::vector<Plugin*>;

  // The plugins already have the settings that the job starts from.
  Player(const Json& job, Chain chain, std::shared_ptr<const Recording> input);

  int64_t length() const { return length_; }           // in samples
  int64_t position() const { return position_; }
  // From the first sample on, the sound is always the same. From another place, the plugins first play the two seconds
  // before it, so that held notes and echoes are there.
  void seek(int64_t to);
  // The next samples, interleaved. Can run beside the main thread. Tells whether only silence follows.
  bool render(std::vector<float>& out, int samples);
  void turn(int plugin, Plugin::ParamID id, double value);  // of a knob that the job leaves still. Not while it renders
  void still(Live::Setup& to) const;                   // what somebody who plays without the film needs to know
  const std::set<std::pair<int, Plugin::ParamID>>& moves() const { return moves_; }  // everything it changes by itself

 private:
  struct Event { int64_t at; int order; size_t note; };
  struct Curve { int plugin; Plugin::ParamID id; bool steps; std::vector<std::pair<double, double>> points; size_t next = 0; double last = -1; };
  struct Note { int64_t start, end; float pitch, velocity; };

  void block(int64_t at, bool playing);
  static double valueAt(const Curve& c, double seconds);

  Chain chain_;
  std::vector<int> delays_;                            // before each plugin, in samples
  std::shared_ptr<const Recording> input_;
  std::vector<Note> notes_;
  std::vector<Event> events_;
  std::vector<Curve> curves_;
  std::set<std::pair<int, Plugin::ParamID>> moves_;
  struct Tempo { double beat, seconds, bpm; };
  std::vector<Tempo> tempo_;
  int channel_ = 0, delay_ = 0;
  size_t nextEvent_ = 0;
  int64_t length_ = 0, ends_ = 0, position_ = 0, clock_ = 0, silent_ = 0;
  float left_[kBlock] {}, right_[kBlock] {};
  std::vector<float> ready_;                           // calculated and not handed out, interleaved
};

}  // namespace offscreen
