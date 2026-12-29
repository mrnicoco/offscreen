// Places sounds around the head of someone who wears headphones. All sounds are first added up in one sound field, written as
// spherical harmonics, and then one filter for each harmonic turns the field into what the two ears hear. So the filters cost
// the same for two sounds as for two hundred, and a sound can move without a click.
#pragma once
#include <array>
#include <utility>
#include <vector>
#include "setting.h"

namespace offscreen {

// Where a track is heard from.
struct Place : Part {
  Setting azimuth, elevation, distance, width;
  void visit(const Visit& f) override {
    f("azimuth_deg", azimuth, { 0, -180, 180, "°", false, true });
    f("elevation_deg", elevation, { 0, -90, 90, "°" });
    f("distance_m", distance, { kSpeakers, 0.5f, 50, "m" });
    f("width_deg", width, { 60, 0, 360, "°" });
  }
  void tick(double t) { visit([t](const char*, Setting& s, Spec) { s.tick(t); }); }
  void skip(int64_t tick, int64_t count) { visit([&](const char*, Setting& s, Spec) { s.skip(tick, count); }); }
  static constexpr float kSpeakers = 2;  // metres, where a sound is as loud as in stereo
};

class Headphones {
 public:
  static constexpr int kOrder = 3, kChannels = (kOrder + 1) * (kOrder + 1), kTaps = 224;
  using Gains = std::array<float, kChannels>;

  explicit Headphones(size_t inputs) : inputs_(inputs), field_(kChannels) { for (auto& c : field_) c.assign(kRoom, 0); }

  // One tick of a stereo sound. `around` holds the place of the sound itself, and then those of the groups that turn with it.
  // Without any, it comes from where the loudspeakers would stand.
  void add(size_t input, const std::vector<const Place*>& around, const float* l, const float* r);
  // What the ears hear in this tick. Returns false if that is nothing.
  bool take(float* l, float* r);

  // How strongly a sound from a direction is in each harmonic: x to the front, y to the left, z up.
  static Gains harmonics(float x, float y, float z);

 private:
  static constexpr size_t kRoom = 4096;
  struct Input { std::array<float, 4> place { -1e9f }; Gains gains[2] {}; bool fresh = true; };
  static std::array<Gains, 2> encode(const std::array<float, 4>& place);
  std::vector<Input> inputs_;
  std::vector<std::vector<float>> field_;  // of each harmonic, the last samples and those of this tick
  size_t at_ = kTaps;
  int ringing_ = 0;                        // ticks until the filters are empty
};

extern const int16_t kEar[Headphones::kChannels][Headphones::kTaps];

}  // namespace offscreen
