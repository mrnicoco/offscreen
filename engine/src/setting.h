// A setting is a base value, plus an optional curve on the timeline, plus any number of modulators.
// The settings of a modulator are settings too, so nesting has no limit.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace offscreen {

constexpr int kRate = 48000;
constexpr int kTick = 16;  // settings are recalculated every 16 samples and interpolated between
constexpr double kTickSeconds = double(kTick) / kRate;
constexpr double kPi = 3.14159265358979323846;

struct Error : std::runtime_error { using std::runtime_error::runtime_error; };

inline float dbToGain(float db) { return db <= -120 ? 0.f : std::pow(10.f, db / 20); }
inline float gainToDb(float gain) { return gain <= 1e-6f ? -120.f : 20 * std::log10(gain); }

// Repeatable random number in [-1, 1) that depends only on its arguments, so playback can start anywhere.
inline float randomAt(uint64_t seed, uint64_t index) {
  uint64_t z = seed * 0x9E3779B97F4A7C15ull + index * 0xD1B54A32D192ED03ull + 0x632BE59BD9B4E019ull;
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
  return float(int32_t((z ^ (z >> 31)) >> 32)) / 2147483648.f;
}

struct Spec {
  float initial, low, high;
  const char* unit;
  bool toGain = false;  // written in dB, used as a multiplier
  bool round = false;   // an angle: a curve or a modulator may turn it past its ends, any number of times
};

class Setting;
using Visit = std::function<void(const char* name, Setting&, Spec)>;

// Anything that owns settings: a source, an effect, a modulator, a send.
struct Part {
  virtual ~Part() = default;
  virtual void visit(const Visit&) = 0;
};

// One note of a sampler, for the modulators that differ from note to note.
struct Press {
  double start = 0, end = 0;  // in seconds from the start of the layer. It ends when the key and the pedal let go
  float pitch = 60, velocity = 0.8f;
  uint64_t index = 0;
};

struct Modulator : Part {
  virtual void restart() = 0;  // back to the start of the layer. The settings are restarted by their owner
  virtual float tick(double t) = 0;  // t is in seconds from the start of the layer, negative before it
  virtual void skip(int64_t tick, int64_t count) = 0;  // the same as `count` ticks from `tick` on, calculated directly
  // In a sampler, some modulators have a value for each note. Their `tick` only moves their settings, and returns 0.
  virtual bool ofNote() const { return false; }
  virtual float note(const Press&, double) const { return 0; }
  virtual bool steady() const { return false; }  // whether that value stays the same while the note sounds
  bool bypassed = false;
};

struct CurvePoint {
  enum Shape { line, hold, smooth } shape = line;  // how to travel from this point to the next
  double time = 0;
  float value = 0;
};

class Setting {
 public:
  std::vector<CurvePoint> curve;
  std::vector<std::unique_ptr<Modulator>> modulators;

  void start(Spec s, float value) {
    spec_ = s;
    base_ = glide_ = value;
    from_ = to_ = convert(std::clamp(value, s.low, s.high));
  }
  void set(float value) {
    if (spec_.round) glide_ += 360 * std::round((value - glide_) / 360);  // the short way around
    base_ = value, settled_ = false;
  }
  void restart() {
    glide_ = base_, next_ = 1, fresh_ = true, settled_ = false;
    for (auto& m : modulators) restartAll(*m), m->restart();
  }
  static void restartAll(Part& p) { p.visit([](const char*, Setting& s, Spec) { s.restart(); }); }
  bool fixed() const { return curve.empty() && modulators.empty(); }  // only moves when someone changes it
  bool steady() const {  // the same, while one note sounds
    return curve.empty() && std::all_of(modulators.begin(), modulators.end(), [](auto& m) { return m->bypassed || m->steady(); });
  }
  float base() const { return base_; }
  const Spec& spec() const { return spec_; }

  void tick(double t) {
    if (settled_) return;
    if (glide_ != base_) {  // 5 ms glide after a live change
      glide_ += (base_ - glide_) * 0.0645f;
      if (std::abs(base_ - glide_) <= 1e-5f * std::max(1.f, std::abs(base_))) glide_ = base_;
    }
    float x = glide_;
    if (!curve.empty()) x += curveAt(t);
    for (auto& m : modulators) if (!m->bypassed) x += m->tick(t);
    sum_ = x;
    x = convert(spec_.round ? x : std::clamp(x, spec_.low, spec_.high));
    from_ = fresh_ ? x : to_;
    to_ = x;
    fresh_ = false;
    settled_ = fixed() && from_ == to_ && glide_ == base_;
  }
  void skip(int64_t tick, int64_t count) {
    if (count > 2) {
      for (auto& m : modulators) m->skip(tick, count - 2);
      tick += count - 2, count = 2;
    }
    for (int64_t i = 0; i < count; ++i) this->tick(double(tick + i) * kTickSeconds);  // two, for the values at both ends
  }
  float now() const { return to_; }
  float of(const Press& note, double t) const {  // its value now for one note of a sampler
    float x = sum_;
    bool own = false;
    for (auto& m : modulators) if (!m->bypassed && m->ofNote()) x += m->note(note, t), own = true;
    if (!own) return to_;
    x = std::clamp(x, spec_.low, spec_.high);
    return spec_.toGain ? dbToGain(x) : x;
  }
  float before() const { return from_; }
  bool still() const { return from_ == to_; }
  double sum() const { return kTick * double(from_) + (kTick + 1) / 2.0 * (double(to_) - from_); }  // of at(0) to at(15)
  float at(int i) const { return from_ + (to_ - from_) * (float(i + 1) / kTick); }

 private:
  float convert(float x) {
    if (!spec_.toGain) return x;
    if (x != lastDb_) lastGain_ = dbToGain(lastDb_ = x);
    return lastGain_;
  }
  float curveAt(double t) {  // time only moves forward, so the search resumes where it stopped
    if (t <= curve.front().time) return curve.front().value;
    while (next_ < curve.size() && curve[next_].time <= t) ++next_;
    if (next_ == curve.size()) return curve.back().value;
    const auto& a = curve[next_ - 1];
    const auto& b = curve[next_];
    if (a.shape == CurvePoint::hold) return a.value;
    double x = (t - a.time) / (b.time - a.time);
    if (a.shape == CurvePoint::smooth) x = x * x * (3 - 2 * x);
    return a.value + (b.value - a.value) * float(x);
  }

  Spec spec_ { 0, -1e9f, 1e9f, "" };
  float base_ = 0, glide_ = 0, sum_ = 0, from_ = 0, to_ = 0, lastDb_ = 1e9f, lastGain_ = 0;
  size_t next_ = 1;
  bool fresh_ = true, settled_ = false;
};

// Attack, hold and exponential decay, from the time since the start. A decay of 0 holds forever.
inline float envelopeAt(double t, float attack, float hold, float decay) {
  if (t < 0) return 0;
  if (t < attack) return float(t / attack);
  double after = t - attack - hold;
  if (after <= 0 || decay <= 0) return 1;
  return float(std::exp(-6.9078 * after / decay));  // -60 dB after `decay` seconds
}

struct Lfo : Modulator {
  enum Shape { sine, triangle, saw, square, steps, drift } shape = sine;
  Setting rate, depth, offset, fadeIn;
  uint64_t seed = 1;
  std::function<double(double)> turns;  // counts the cycles until a moment, if they follow the beats or the frames of the film
  bool everyNote = false;  // in a sampler: starts again for each note, which then has its own

  void visit(const Visit& f) override {
    f("rate_hz", rate, { 1, 0, 200, "Hz" });
    f("depth", depth, { 0, -1e6f, 1e6f, "" });
    f("phase", offset, { 0, -1, 1, "turns" });
    f("fade_in_s", fadeIn, { 0, 0, 600, "s" });
  }
  void restart() override { turns_ = 0, ticks_ = 0; }
  float tick(double t) override {
    rate.tick(t), depth.tick(t), offset.tick(t), fadeIn.tick(t);
    if (everyNote) return 0;
    keepRate();
    double p = (turns ? turns(std::max(0.0, t)) : turns_ + double(ticks_) * speed_ * kTickSeconds) + offset.now();
    double cycle = std::floor(p);
    if (t >= 0) ++ticks_;
    return wave(p - cycle, int64_t(cycle)) * depth.now() * (fadeIn.now() > 0 ? float(std::clamp(t / fadeIn.now(), 0.0, 1.0)) : 1.f);
  }
  bool ofNote() const override { return everyNote; }
  float note(const Press& n, double t) const override {
    double since = std::max(0.0, t - n.start), p = (turns ? turns(n.start + since) - turns(n.start) : since * rate.of(n, t)) + offset.of(n, t);
    double cycle = std::floor(p);
    float rise = fadeIn.of(n, t);
    return wave(p - cycle, int64_t(cycle) + int64_t(n.index << 20)) * depth.of(n, t) * (rise > 0 ? float(std::min(since / rise, 1.0)) : 1.f);
  }
  void skip(int64_t tick, int64_t count) override {
    depth.skip(tick, count), offset.skip(tick, count), fadeIn.skip(tick, count);
    int64_t first = std::max<int64_t>(tick, 0), end = tick + count;
    if (rate.fixed()) {
      rate.skip(tick, count), keepRate();
      ticks_ += std::max<int64_t>(0, end - first);
    } else {
      rate.skip(tick, std::min(first, end) - tick);
      for (int64_t i = first; i < end; ++i) rate.tick(double(i) * kTickSeconds), keepRate(), ++ticks_;
    }
  }

 private:
  float wave(double p, int64_t cycle) const {
    switch (shape) {
      case sine: return float(std::sin(2 * kPi * p));
      case triangle: return float(1 - 4 * std::abs(p - 0.5));
      case saw: return float(2 * p - 1);
      case square: return p < 0.5 ? 1.f : -1.f;
      case steps: return randomAt(seed, uint64_t(cycle));
      case drift: {
        float a = randomAt(seed, uint64_t(cycle)), b = randomAt(seed, uint64_t(cycle + 1));
        return a + (b - a) * float(p * p * (3 - 2 * p));
      }
    }
    return 0;
  }
  void keepRate() {  // counts ticks at one speed, so that any moment can be reached directly
    if (rate.now() == speed_) return;
    turns_ += double(ticks_) * speed_ * kTickSeconds;
    ticks_ = 0, speed_ = rate.now();
  }
  double turns_ = 0, speed_ = 0;
  int64_t ticks_ = 0;
};

struct EnvelopeModulator : Modulator {
  Setting attack, hold, decay, depth;
  const std::vector<double>* noteStarts = nullptr;  // set when the envelope restarts on every note
  bool everyNote = false;                           // in a sampler: each note has its own

  void visit(const Visit& f) override {
    f("attack_s", attack, { 0.01f, 0, 600, "s" });
    f("hold_s", hold, { 0, 0, 600, "s" });
    f("decay_s", decay, { 1, 0, 600, "s" });
    f("depth", depth, { 0, -1e6f, 1e6f, "" });
  }
  void restart() override { next_ = 0; }
  float tick(double t) override {
    attack.tick(t), hold.tick(t), decay.tick(t), depth.tick(t);
    if (everyNote) return 0;
    double since = t;
    if (noteStarts) {
      while (next_ < noteStarts->size() && (*noteStarts)[next_] <= t) ++next_;
      since = next_ ? t - (*noteStarts)[next_ - 1] : -1;
    }
    return envelopeAt(since, attack.now(), hold.now(), decay.now()) * depth.now();
  }
  bool ofNote() const override { return everyNote; }
  float note(const Press& n, double t) const override { return envelopeAt(t - n.start, attack.of(n, t), hold.of(n, t), decay.of(n, t)) * depth.of(n, t); }
  void skip(int64_t tick, int64_t count) override { for (auto* s : { &attack, &hold, &decay, &depth }) s->skip(tick, count); }

 private:
  size_t next_ = 0;
};

// In a sampler: how hard a note is played, how high it is, or a value that is drawn for it.
struct NoteModulator : Modulator {
  enum By { velocity, key, random } by;
  Setting depth, centre;
  uint64_t seed = 1;

  explicit NoteModulator(By b) : by(b) {}
  void visit(const Visit& f) override {
    f("depth", depth, { 0, -1e6f, 1e6f, "" });
    if (by == key) f("centre", centre, { 60, 0, 127, "" });
  }
  void restart() override {}
  float tick(double t) override { depth.tick(t), centre.tick(t); return 0; }
  bool ofNote() const override { return true; }
  bool steady() const override { return depth.steady() && centre.steady(); }
  float note(const Press& n, double t) const override {
    float x = by == velocity ? n.velocity : by == key ? (n.pitch - centre.of(n, t)) / 12 : randomAt(seed, n.index);
    return x * depth.of(n, t);
  }
  void skip(int64_t tick, int64_t count) override { depth.skip(tick, count), centre.skip(tick, count); }
};

// Something that the player moves, such as the modulation wheel.
struct ControlModulator : Modulator {
  Setting depth, value;
  void visit(const Visit& f) override { f("depth", depth, { 0, -1e6f, 1e6f, "" }); }
  void restart() override { value.restart(); }
  float tick(double t) override { depth.tick(t), value.tick(t); return value.now() * depth.now(); }
  void skip(int64_t tick, int64_t count) override { depth.skip(tick, count), value.skip(tick, count); }
};

// How loud a track is after its fader, for every tick of the last moments.
struct Loudness {
  std::vector<float> history;  // its size is a power of two
  int delay = 0;               // ticks by which the track comes out late
  float& at(int64_t tick) { return history[size_t(tick) & (history.size() - 1)]; }
};
// Reads the loudness of another track at the moment that the reader is working on, whatever delays lie between them.
struct Listener {
  Loudness* track = nullptr;
  int64_t start = 0;           // of the layer that listens
  const int64_t* hit = nullptr;  // for the sound of a drum pad, whose time starts at each hit
  float at(double t) const { return track ? track->at(std::llround(t / kTickSeconds) + start + (hit ? *hit : 0) + track->delay) : 0; }
};

struct Follower : Modulator {
  Setting floor, full, attack, release, depth;
  Listener listener;

  void visit(const Visit& f) override {
    f("floor_db", floor, { -40, -120, 20, "dB" });
    f("full_db", full, { -12, -120, 20, "dB" });
    f("attack_ms", attack, { 30, 0.1f, 5000, "ms" });
    f("release_ms", release, { 300, 0.1f, 20000, "ms" });
    f("depth", depth, { 0, -1e6f, 1e6f, "" });
  }
  void restart() override { value_ = 0; }
  float tick(double t) override {
    for (auto* s : { &floor, &full, &attack, &release, &depth }) s->tick(t);
    float target = std::clamp((gainToDb(listener.at(t)) - floor.now()) / std::max(1.f, full.now() - floor.now()), 0.f, 1.f);
    float ms = target > value_ ? attack.now() : release.now();
    value_ += (target - value_) * float(1 - std::exp(-1000 * kTickSeconds / ms));
    return value_ * depth.now();
  }
  void skip(int64_t tick, int64_t count) override { for (auto* s : { &floor, &full, &attack, &release, &depth }) s->skip(tick, count); }

 private:
  float value_ = 0;
};

// Something measured in the film, such as its movement or its brightness, or any other list of values over time.
struct SignalModulator : Modulator {
  Setting floor, full, smooth, depth;
  std::shared_ptr<const std::vector<float>> values;
  double rate = 24, start = 0;  // values per second, and where the layer starts in the project
  const int64_t* hit = nullptr;

  void visit(const Visit& f) override {
    f("floor", floor, { 0, -1e6f, 1e6f, "" });
    f("full", full, { 1, -1e6f, 1e6f, "" });
    f("smooth_ms", smooth, { 80, 0, 20000, "ms" });
    f("depth", depth, { 0, -1e6f, 1e6f, "" });
  }
  void restart() override {}
  float tick(double t) override {
    for (auto* s : { &floor, &full, &smooth, &depth }) s->tick(t);
    double x = (t + start + (hit ? double(*hit) * kTickSeconds : 0)) * rate, half = smooth.now() * rate / 2000;
    double value = half < 1e-9 ? at(x) : (area(x + half) - area(x - half)) / (2 * half);  // the mean around this moment
    return std::clamp(float(value - floor.now()) / (full.now() == floor.now() ? 1.f : full.now() - floor.now()), 0.f, 1.f) * depth.now();
  }
  void skip(int64_t tick, int64_t count) override { for (auto* s : { &floor, &full, &smooth, &depth }) s->skip(tick, count); }
  void prepare() {               // the sum of all values before each one, so that a long mean costs no more than a short one
    sums_.assign(1, 0);
    for (size_t i = 0; i + 1 < values->size(); ++i) sums_.push_back(sums_.back() + ((*values)[i] + (*values)[i + 1]) / 2.0);
  }

 private:
  double at(double x) const {
    x = std::clamp(x, 0.0, double(values->size() - 1));
    size_t i = std::min(size_t(x), values->size() - 1), j = std::min(i + 1, values->size() - 1);
    return (*values)[i] + ((*values)[j] - (*values)[i]) * (x - double(i));
  }
  double area(double x) const {  // below the straight lines between the values, which hold at both ends
    double last = double(values->size() - 1);
    if (x <= 0) return x * values->front();
    if (x >= last) return sums_.back() + (x - last) * values->back();
    size_t i = size_t(x);
    return sums_[i] + ((*values)[i] + at(x)) / 2 * (x - double(i));
  }
  std::vector<double> sums_;
};

// Filter whose cutoff can move quickly without becoming unstable.
struct Svf {
  float s1 = 0, s2 = 0;
  static float g(float hz) { return float(std::tan(kPi * std::clamp(hz, 10.f, 0.45f * kRate) / kRate)); }
  struct Out { float low, band, high; };
  Out run(float x, float g, float k) {
    float a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
    float v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1, s2 = 2 * v2 - s2;
    return { v2, v1, x - k * v1 - v2 };
  }
};

}  // namespace offscreen
