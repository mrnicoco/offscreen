// Turns beats into seconds and back. A beat is a quarter note.
#pragma once
#include "reading.h"

namespace offscreen {

class Tempo {
 public:
  struct Point { double beat, time, bpm; };

  explicit Tempo(const Json& points = nullptr) {
    points_.push_back({ 0, 0, 120 });
    bool first = true;
    for (auto& p : points) {
      double beat = p.value("beat", 0.0), bpm = p.value("bpm", 120.0);
      if (bpm <= 0 || (first ? beat != 0 : beat <= points_.back().beat)) throw Error("tempo: start at beat 0, then go forward, with a bpm above 0");
      if (first) points_.back().bpm = bpm;
      else points_.push_back({ beat, seconds(beat), bpm });
      first = false;
    }
  }
  double seconds(double beat) const {
    size_t i = points_.size() - 1;
    while (i > 0 && points_[i].beat > beat) --i;
    return points_[i].time + (beat - points_[i].beat) * 60 / points_[i].bpm;
  }
  double beats(double time) const {
    size_t i = points_.size() - 1;
    while (i > 0 && points_[i].time > time) --i;
    return points_[i].beat + (time - points_[i].time) * points_[i].bpm / 60;
  }
  const std::vector<Point>& points() const { return points_; }

 private:
  std::vector<Point> points_;
};

}  // namespace offscreen
