// Plays an instrument that is made of recordings: which of them sound for each note, and how.
//
// The notes are known ahead, so all choices are made once, by `cast`: every recording that will start, and when. That way
// playing can begin anywhere, only the recordings that are needed have to be there, and each render is the same.
#pragma once
#include <array>
#include "sources.h"

namespace offscreen {

// One recording and the notes that it plays for.
struct Zone {
  struct Loop {
    int64_t from = 0, to = 0, fade = 0;    // in samples of the file, as are `start` and `end`. No loop if from and to are equal
    bool alternate = false, untilRelease = false;
  };
  std::string id, file;
  std::shared_ptr<const Recording> recording;  // only if a note plays it
  int low = 0, high = 127;                 // keys
  float soft = 0, loud = 1;                // velocities, up to but without the second, unless that is 1
  float keyIn = 0, keyOut = 0, softIn = 0, loudOut = 0;  // how wide it fades in and out inside these ranges
  float root = 60, tune = 0, gain = 1, pan = 0;
  int64_t start = 0, end = 0;              // 0 is the end of the file
  Loop loop;
  int round = 0;                           // which of several takes it is, from 1 on, or 0 if it always plays
  bool reverse = false;
  double beats = 0;                        // its length in beats, if it follows the tempo
};

// Zones that share their settings.
struct ZoneGroup : Part {
  enum On { press, first, legato, release, pedalDown, pedalUp } on = press;
  enum Shape { none, low, high, band, notch } filter = none;
  enum Mode { resample, tone, texture } mode = resample;
  std::string id, choke, dynamics;
  int key = -1, limit = 0;                 // the key that switches it on, and the most voices
  bool oneShot = false, randomRounds = false, muted = false, steep = false;
  std::vector<std::unique_ptr<Zone>> zones;
  Setting level, pan, pitch, tracking, touch, attack, hold, decay, sustain, release_, offset, heldDecay;
  Setting cutoff, resonance, filterEnv, filterAttack, filterDecay, filterSustain, filterRelease, filterTouch, filterTracking;
  Setting speed, grain, scatter;
  Setting dynamic;                         // what the player does with the control called `dynamics`
  bool played = false;                     // whether there is such a control. Otherwise the velocity counts

  void visit(const Visit& f) override {
    f("level_db", level, { 0, -120, 24, "dB", true });
    f("pan", pan, { 0, -1, 1, "" });
    f("pitch", pitch, { 0, -72, 72, "semitones" });
    f("key_tracking", tracking, { 1, 0, 2, "" });
    f("velocity_amount", touch, { 1, 0, 1, "" });
    f("attack_s", attack, { 0.001f, 0, 60, "s" });
    f("hold_s", hold, { 0, 0, 60, "s" });
    f("decay_s", decay, { 0.5f, 0.001f, 60, "s" });
    f("sustain", sustain, { 1, 0, 1, "" });
    f("release_s", release_, { 0.2f, 0.001f, 60, "s" });
    f("start_s", offset, { 0, 0, 600, "s" });
    f("held_decay_db", heldDecay, { 0, 0, 60, "dB/s" });
    f("cutoff_hz", cutoff, { 20000, 20, 20000, "Hz" });
    f("resonance", resonance, { 0, 0, 0.98f, "" });
    f("filter_octaves", filterEnv, { 0, -10, 10, "octaves" });
    f("filter_attack_s", filterAttack, { 0.005f, 0, 60, "s" });
    f("filter_decay_s", filterDecay, { 0.5f, 0.001f, 60, "s" });
    f("filter_sustain", filterSustain, { 0, 0, 1, "" });
    f("filter_release_s", filterRelease, { 0.3f, 0.001f, 60, "s" });
    f("filter_velocity", filterTouch, { 0, -10, 10, "octaves" });
    f("filter_tracking", filterTracking, { 0, 0, 2, "" });
    f("speed", speed, { 1, 0, 8, "x" });
    f("grain_ms", grain, { 80, 5, 1000, "ms" });
    f("scatter_ms", scatter, { 0, 0, 5000, "ms" });
  }
};

// The samples of a zone as one line without an end, where loops are written out.
class Strip {
 public:
  Strip() = default;
  explicit Strip(const Zone& z);
  // The sample at a place between samples, with a table of the Resampler for the speed. `r` stays as it is if both sides are the same.
  void read(double position, const float* table, float& l, float& r) const;
  void release(double position);         // a loop that ends with its note plays on to the end from here
  bool loops() const { return length_ > 0 && turns_ == kForever; }
  double end() const { return loops() ? 1e18 : double(end_ + (length_ > 0 ? turns_ * length_ : 0)); }
  bool mono() const { return l_ == r_; }
  bool cut() const { return cut_; }      // whether the file goes on after the end
  explicit operator bool() const { return size_ > 0; }

 private:
  static constexpr int64_t kForever = INT64_MAX / 4;
  int64_t turnAt(int64_t i) const { return length_ == 0 || i < from_ ? 0 : std::min((i - from_) / length_, turns_); }
  void one(int64_t i, float& l, float& r) const;
  const float *l_ = nullptr, *r_ = nullptr;
  int64_t size_ = 0, start_ = 0, end_ = 0, from_ = 0, length_ = 0, fade_ = 0, turns_ = kForever;
  bool alternate_ = false, untilRelease_ = false, reverse_ = false, cut_ = false;
};

struct Sampler : Source, Score {
  enum Voicing { poly, mono, legato } voicing = poly;
  int limit = 64, firstKey = -1;           // the most voices, and the key switch that counts before the first one is played
  uint64_t seed = 1;
  std::vector<std::unique_ptr<ZoneGroup>> groups;
  std::function<double(double)> beats;     // since the start of the project, for a moment of this layer
  Setting pitch, glide, legatoFade, legatoSkip;
  Performance performance;

  void visit(const Visit& f) override {
    f("pitch", pitch, { 0, -72, 72, "semitones" });
    f("glide_s", glide, { 0, 0, 10, "s" });
    f("legato_fade_s", legatoFade, { 0.08f, 0.001f, 5, "s" });
    f("legato_skip_s", legatoSkip, { 0.05f, 0, 10, "s" });
  }
  void cast();                             // after the notes, the groups and the performance are known
  std::vector<Zone*> played() const;       // the zones that some note needs
  void rest() { starts_.clear(); }         // plays nothing

  void restart() override;
  bool run(double t, float* l, float* r) override;
  void skip(int64_t tick, int64_t count) override;
  bool over() const override { return next_ == starts_.size(); }

 private:
  static constexpr double kNever = 1e15;
  // A recording that starts to play.
  struct Start {
    const ZoneGroup* group;
    Zone* zone;
    Press note;                            // its end is `kNever` if it plays on when the key is let go
    double held = 0;                       // for a sound of the release: how long the key was down
    double cut = kNever;                   // when something else stops it
    float gain = 1, from = -1;             // the key that it glides from, or -1
    int placement = -1;
    bool tied = false, tiedCut = false;    // it takes over from another note, or hands over to one
    int64_t tick() const { return int64_t(std::floor(note.start / kTickSeconds - 0.5)) + 1; }
  };
  struct Voice {
    const Start* start = nullptr;
    Strip strip;
    double at = 0, natural = 0, step = 0;  // in the recording: the place, and the place if time were not stretched
    double first = 0;
    int64_t age = 0;                       // samples
    struct Grain { double at = 0; bool on = false; } grains[2];
    int64_t grain = 0, count = 0;          // half the length of one, and how many began
    float l = 0, r = 0, g = 0;
    bool fresh = true, let = false, done = false;
    Svf filter[2][2];
  };

  template <class F> void visitAll(F f);
  bool direct() const;
  double ends(const Start& s) const;       // when it is silent for sure
  Voice voice(const Start& s, double t) const;
  void begin(double t, double target = -1);
  void drift(Voice& v, double t) const;    // moves on by one tick without sound
  void jump(Voice& v, int64_t end) const;  // to a tick, when nothing moves its pitch or its speed
  void play(Voice& v, double t, float* l, float* r) const;
  void settle(Voice& v, double t) const;   // the gain and the filter after a jump
  double stepOf(const Voice& v, double t) const;
  double placeAt(const Voice& v, double t) const;
  void sow(Voice& v, double at, double natural) const;  // the next grain
  void gains(const Voice& v, double t, float& l, float& r) const;
  float cutoffOf(const Voice& v, double t) const;

  std::vector<Start> starts_;              // in time
  std::vector<Voice> voices_;
  size_t next_ = 0;
};

}  // namespace offscreen
