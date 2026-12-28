// Effects that can be inserted on any layer, track, group, bus or on the master.
#pragma once
#include <array>
#include "setting.h"

namespace offscreen {

struct Effect : Part {
  Setting mix;
  std::string id;
  void visit(const Visit& f) override {
    f("mix", mix, { 1, 0, 1, "" });
    settings(f);
  }
  virtual void settings(const Visit&) = 0;
  virtual void run(double t, float* l, float* r) = 0;
  virtual int latency() const { return 0; }          // in samples, always a multiple of kTick
  virtual double tail() const { return 0.1; }        // seconds of sound left once the input stops
  virtual void clear() = 0;                          // forget all sound
  virtual float reduction() const { return 0; }      // of a compressor or limiter, now, in dB

  void prepare() { visit([this](const char*, Setting& s, Spec) { all_.push_back(&s); }); }  // once, before the first tick
  void tick(double t) { for (auto* s : all_) s->tick(t); }
  void skip(int64_t tick, int64_t count) { for (auto* s : all_) s->skip(tick, count); }
  void process(double t, float* l, float* r) {
    if (mix.still() && mix.now() == 1) return run(t, l, r);
    float dl[kTick], dr[kTick];
    dry(l, r, dl, dr);
    run(t, l, r);
    for (int i = 0; i < kTick; ++i) l[i] = dl[i] + (l[i] - dl[i]) * mix.at(i), r[i] = dr[i] + (r[i] - dr[i]) * mix.at(i);
  }
  virtual void dry(const float* l, const float* r, float* dl, float* dr) { std::copy(l, l + kTick, dl), std::copy(r, r + kTick, dr); }

 protected:
  std::vector<Setting*> all_;
};

struct Filter : Effect {
  enum Mode { low, high, band } mode = low;
  bool steep = false;  // 24 dB per octave instead of 12
  Setting cutoff, resonance;
  void settings(const Visit& f) override {
    f("cutoff_hz", cutoff, { mode == high ? 30.f : 2000.f, 20, 20000, "Hz" });
    f("resonance", resonance, { 0.3f, 0, 0.98f, "" });
  }
  void run(double, float* l, float* r) override {
    float a = Svf::g(cutoff.before()), b = Svf::g(cutoff.now());
    for (int i = 0; i < kTick; ++i) {
      float g = a + (b - a) * (float(i + 1) / kTick), k = 2 - 2 * resonance.at(i);
      for (int stage = 0; stage <= int(steep); ++stage) {
        l[i] = pick(state_[stage][0].run(l[i], g, k), k);
        r[i] = pick(state_[stage][1].run(r[i], g, k), k);
      }
    }
  }
  void clear() override { for (auto& s : state_) s[0] = s[1] = {}; }

 private:
  float pick(Svf::Out o, float k) const { return mode == low ? o.low : mode == high ? o.high : o.band * k; }
  Svf state_[2][2];
};

struct Equaliser : Effect {
  struct Band : Part {
    enum Shape { bell, lowShelf, highShelf } shape = bell;
    std::string id;
    Setting hz, gain, q;
    Svf state[2];
    void visit(const Visit& f) override {
      f("hz", hz, { 1000, 20, 20000, "Hz" });
      f("gain_db", gain, { 0, -36, 36, "dB" });
      f("q", q, { 0.8f, 0.1f, 20, "" });
    }
  };
  std::vector<std::unique_ptr<Band>> bands;
  void settings(const Visit&) override {}
  void add(std::unique_ptr<Band> b) {
    for (auto* s : { &b->hz, &b->gain, &b->q }) all_.push_back(s);
    bands.push_back(std::move(b));
  }
  void run(double, float* l, float* r) override {
    for (auto& b : bands) {
      float a = std::pow(10.f, b->gain.now() / 40), g = Svf::g(b->hz.now()), k = 1 / b->q.now();
      float direct = 1, mid = 0, low = 0;
      if (b->shape == Band::bell) k /= a, mid = k * (a * a - 1);
      if (b->shape == Band::lowShelf) g /= std::sqrt(a), mid = k * (a - 1), low = a * a - 1;
      if (b->shape == Band::highShelf) g *= std::sqrt(a), direct = a * a, mid = k * (1 - a) * a, low = 1 - a * a;
      for (int i = 0; i < kTick; ++i) {
        auto x = b->state[0].run(l[i], g, k), y = b->state[1].run(r[i], g, k);
        l[i] = direct * l[i] + mid * x.band + low * x.low, r[i] = direct * r[i] + mid * y.band + low * y.low;
      }
    }
  }
  void clear() override { for (auto& b : bands) b->state[0] = b->state[1] = {}; }
};

struct Compressor : Effect {
  Setting threshold, ratio, knee, attack, release, makeup;
  Listener key;  // another track, when that track controls this compressor
  void settings(const Visit& f) override {
    f("threshold_db", threshold, { -20, -80, 0, "dB" });
    f("ratio", ratio, { 4, 1, 100, ":1" });
    f("knee_db", knee, { 6, 0, 40, "dB" });
    f("attack_ms", attack, { 5, 0.1f, 1000, "ms" });
    f("release_ms", release, { 120, 1, 10000, "ms" });
    f("makeup_db", makeup, { 0, -40, 40, "dB" });
  }
  float reduction() const override { return reduction_; }
  void run(double t, float* l, float* r) override {
    float peak = 0;
    if (key.track) peak = key.at(t);
    else for (int i = 0; i < kTick; ++i) peak = std::max({ peak, std::abs(l[i]), std::abs(r[i]) });
    float over = gainToDb(peak) - threshold.now(), half = knee.now() / 2, slope = 1 / ratio.now() - 1;
    float target = over <= -half ? 0 : over >= half ? slope * over : slope * (over + half) * (over + half) / (4 * half);
    float ms = target < reduction_ ? attack.now() : release.now();
    reduction_ += (target - reduction_) * float(1 - std::exp(-1000 * kTickSeconds / ms));
    float to = std::pow(10.f, (reduction_ + makeup.now()) / 20), from = gain_ < 0 ? to : gain_;
    for (int i = 0; i < kTick; ++i) { float g = from + (to - from) * (float(i + 1) / kTick); l[i] *= g, r[i] *= g; }
    gain_ = to;
  }
  double tail() const override { return 0.1 + release.now() / 200; }
  void clear() override { reduction_ = 0, gain_ = -1; }

 private:
  float reduction_ = 0, gain_ = -1;
};

struct Echo : Effect {
  Setting time, feedback, dark, thin, cross;
  void settings(const Visit& f) override {
    f("time_s", time, { 0.35f, 0.001f, 4, "s" });
    f("feedback", feedback, { 0.35f, 0, 0.98f, "" });
    f("dark_hz", dark, { 6000, 100, 20000, "Hz" });  // each repeat loses what is above
    f("thin_hz", thin, { 80, 10, 5000, "Hz" });      // and what is below
    f("cross", cross, { 0, 0, 1, "" });              // 1 makes the repeats jump from side to side
  }
  void run(double, float* l, float* r) override {
    if (line_[0].empty()) for (auto& x : line_) x.assign(kSize, 0);
    float a = 1 - std::exp(-2 * float(kPi) * dark.now() / kRate), b = 1 - std::exp(-2 * float(kPi) * thin.now() / kRate);
    for (int i = 0; i < kTick; ++i) {
      double back = std::max(4.0, double(time.at(i)) * kRate);
      float out[2], c = cross.at(i), fb = feedback.at(i);
      for (int ch = 0; ch < 2; ++ch) {
        float x = read(line_[ch], back);
        low_[ch] += (x - low_[ch]) * a, sub_[ch] += (low_[ch] - sub_[ch]) * b;
        out[ch] = low_[ch] - sub_[ch];
      }
      float mono = (l[i] + r[i]) / 2, inL = l[i] + (mono - l[i]) * c, inR = r[i] * (1 - c);
      line_[0][write_] = inL + fb * (out[0] + (out[1] - out[0]) * c);
      line_[1][write_] = inR + (c > 0 ? c * out[0] : 0) * (1 - (1 - fb) * (1 - c)) + fb * (1 - c) * out[1];
      write_ = (write_ + 1) % kSize;
      l[i] = out[0], r[i] = out[1];
    }
  }
  double tail() const override {
    return std::min(60.0, time.now() * (2 + (feedback.now() > 0 ? -11.5 / std::log(double(feedback.now())) : 0) * (1 + cross.now())));
  }
  void clear() override { for (auto& x : line_) std::fill(x.begin(), x.end(), 0.f); low_[0] = low_[1] = sub_[0] = sub_[1] = 0; }

 private:
  static constexpr int kSize = 4 * kRate + 64;
  float read(const std::vector<float>& x, double back) const {
    double p = write_ - back;
    if (p < 0) p += kSize;
    int i = int(p);
    float f = float(p - i), a = x[size_t((i + kSize - 1) % kSize)], b = x[size_t(i % kSize)], c = x[size_t((i + 1) % kSize)], d = x[size_t((i + 2) % kSize)];
    return b + 0.5f * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
  }
  std::vector<float> line_[2];
  float low_[2] {}, sub_[2] {};
  int write_ = 0;
};

struct Reverb : Effect {
  Setting decay, size, damping, lowCut, before, width;
  void settings(const Visit& f) override {
    f("decay_s", decay, { 2.5f, 0.1f, 60, "s" });
    f("size", size, { 1, 0.2f, 3, "x" });
    f("damping_hz", damping, { 6000, 200, 20000, "Hz" });
    f("low_cut_hz", lowCut, { 60, 10, 2000, "Hz" });
    f("predelay_ms", before, { 15, 0, 500, "ms" });
    f("width", width, { 1, 0, 1, "" });
  }
  void run(double t, float* l, float* r) override {
    if (pre_.empty()) allocate();
    if (t < last_) turn_ += last_ + kTickSeconds - t;  // a loop goes back in time, but the room moves on
    last_ = t, t += turn_;
    float cut = 1 - std::exp(-2 * float(kPi) * lowCut.now() / kRate), damp = 1 - std::exp(-2 * float(kPi) * damping.now() / kRate);
    float keep[kLines], from[kLines], to[kLines];
    for (int n = 0; n < kLines; ++n) {
      double wander = 8 * std::sin(2 * kPi * (0.31 + 0.083 * n) * t + n);  // avoids a metallic ring
      to[n] = float(kLengths[n] * size.now() + wander);
      from[n] = length_[n] < 0 ? to[n] : length_[n];
      length_[n] = to[n];
      keep[n] = float(std::pow(10, -3.0 * kLengths[n] * size.now() / kRate / decay.now()));
    }
    for (int i = 0; i < kTick; ++i) {
      float mix = float(i + 1) / kTick;
      pre_[size_t(prePos_) * 2] = l[i], pre_[size_t(prePos_) * 2 + 1] = r[i];
      double back = before.at(i) * kRate / 1000;
      float in[2];
      for (int ch = 0; ch < 2; ++ch) {
        float x = readPre(back, ch);
        cut_[ch] += (x - cut_[ch]) * cut;
        x -= cut_[ch];
        for (int d = 0; d < 4; ++d) x = diffuse(ch * 4 + d, x);
        in[ch] = x;
      }
      prePos_ = (prePos_ + 1) % kPre;
      float x[kLines], sum = 0;
      for (int n = 0; n < kLines; ++n) {
        float len = from[n] + (to[n] - from[n]) * mix, p = float(write_) - len;
        if (p < 0) p += kLine;
        int a = int(p);
        const auto& line = line_[n];
        float y = line[size_t(a % kLine)] + (line[size_t((a + 1) % kLine)] - line[size_t(a % kLine)]) * (p - float(a));
        damp_[n] += (y - damp_[n]) * damp;
        x[n] = damp_[n] * keep[n], sum += x[n];
      }
      for (int n = 0; n < kLines; ++n) line_[n][size_t(write_)] = x[n] - sum * (2.f / kLines) + in[n & 1] * ((n & 2) ? -1.f : 1.f);
      write_ = (write_ + 1) % kLine;
      float a = (x[0] - x[2] + x[4] - x[6]) * 0.4f, b = (x[1] - x[3] + x[5] - x[7]) * 0.4f, m = (a + b) / 2, w = width.at(i);
      l[i] = m + (a - m) * w, r[i] = m + (b - m) * w;
    }
  }
  double tail() const override { return std::min(90.0, 0.3 + before.now() / 1000 + decay.now() * 1.7); }
  void clear() override {
    if (!pre_.empty()) allocate();
    std::fill(std::begin(damp_), std::end(damp_), 0.f);
    cut_[0] = cut_[1] = 0;
  }

 private:
  static constexpr int kLines = 8, kLine = 12288, kPre = 24576;
  static constexpr std::array<int, 8> kLengths { 1423, 1777, 2137, 2473, 2903, 3257, 3607, 3989 };
  static constexpr std::array<int, 8> kDiffuse { 142, 107, 379, 277, 151, 113, 389, 283 };
  void allocate() {
    pre_.assign(kPre * 2, 0);
    for (auto& x : line_) x.assign(kLine, 0);
    for (int n = 0; n < 8; ++n) spread_[n].assign(size_t(kDiffuse[n]), 0);
  }
  float readPre(double back, int ch) const {
    double p = prePos_ - back;
    if (p < 0) p += kPre;
    int a = int(p);
    float x = pre_[size_t(a % kPre) * 2 + ch], y = back < 1 ? x : pre_[size_t((a + 1) % kPre) * 2 + ch];
    return x + (y - x) * float(p - a);
  }
  float diffuse(int n, float x) {
    auto& line = spread_[n];
    float& slot = line[size_t(spreadPos_[n])];
    float old = slot, out = old - 0.62f * x;
    slot = x + 0.62f * out;
    spreadPos_[n] = (spreadPos_[n] + 1) % kDiffuse[n];
    return out;
  }
  double last_ = -1e18, turn_ = 0;
  std::vector<float> pre_, line_[kLines], spread_[8];
  float length_[kLines] { -1, -1, -1, -1, -1, -1, -1, -1 }, damp_[kLines] {}, cut_[2] {};
  int prePos_ = 0, write_ = 0, spreadPos_[8] {};
};

struct Saturator : Effect {
  Setting drive, output;
  void settings(const Visit& f) override {
    f("drive_db", drive, { 12, -24, 60, "dB", true });
    f("output_db", output, { -6, -60, 24, "dB", true });
  }
  void run(double, float* l, float* r) override {
    for (int i = 0; i < kTick; ++i) l[i] = bend(l[i] * drive.at(i), 0) * output.at(i), r[i] = bend(r[i] * drive.at(i), 1) * output.at(i);
  }
  void clear() override { x_[0] = x_[1] = 0, area_[0] = area_[1] = 0; }

 private:
  // Soft clipping averaged between two samples, which removes most of the harsh digital overtones.
  float bend(double x, int ch) {
    double area = std::abs(x) + std::log1p(std::exp(-2 * std::abs(x))) - 0.69314718055994531, dx = x - x_[ch];
    double y = std::abs(dx) < 1e-4 ? std::tanh((x + x_[ch]) / 2) : (area - area_[ch]) / dx;
    x_[ch] = x, area_[ch] = area;
    return float(y);
  }
  double x_[2] {}, area_[2] {};
};

struct Width : Effect {
  Setting width;
  void settings(const Visit& f) override { f("width", width, { 1, 0, 2, "x" }); }
  void run(double, float* l, float* r) override {
    for (int i = 0; i < kTick; ++i) { float m = (l[i] + r[i]) / 2, s = (l[i] - r[i]) / 2 * width.at(i); l[i] = m + s, r[i] = m - s; }
  }
  void clear() override {}
};

// Looks 5 ms ahead, so no sample passes the ceiling. The mixer corrects the delay.
struct Limiter : Effect {
  static constexpr int kAhead = 15;  // ticks
  Setting ceiling, release, input;
  void settings(const Visit& f) override {
    f("input_db", input, { 0, -24, 36, "dB", true });
    f("ceiling_db", ceiling, { -1, -40, 0, "dB", true });
    f("release_ms", release, { 100, 1, 5000, "ms" });
  }
  int latency() const override { return kAhead * kTick; }
  float reduction() const override { return gainToDb(gain_); }
  void run(double, float* l, float* r) override {
    float peak = 0;
    auto& slot = held_[size_t(now_ % (kAhead + 1))];
    for (int i = 0; i < kTick; ++i) {
      slot[size_t(i)] = l[i] * input.at(i), slot[size_t(kTick + i)] = r[i] * input.at(i);
      peak = std::max({ peak, std::abs(slot[size_t(i)]), std::abs(slot[size_t(kTick + i)]) });
    }
    needed_[size_t(now_ % (kAhead + 1))] = peak > ceiling.now() ? ceiling.now() / peak : 1;
    float lowest = *std::min_element(needed_.begin(), needed_.end());
    smooth_ = std::min(lowest, smooth_ + (1 - smooth_) * float(1 - std::exp(-1000 * kTickSeconds / release.now())));
    history_[size_t(now_ % kAhead)] = smooth_;
    float to = 0;
    for (float g : history_) to += g / kAhead;
    const auto& out = held_[size_t((now_ + 1) % (kAhead + 1))];  // the oldest tick
    for (int i = 0; i < kTick; ++i) {
      float g = gain_ + (to - gain_) * (float(i + 1) / kTick);
      l[i] = out[size_t(i)] * g, r[i] = out[size_t(kTick + i)] * g;
    }
    gain_ = to, ++now_;
  }
  void dry(const float* l, const float* r, float* dl, float* dr) override {
    const auto& old = dry_[size_t(now_ % kAhead)];
    for (int i = 0; i < kTick; ++i) dl[i] = old[size_t(i)], dr[i] = old[size_t(kTick + i)];
    auto& slot = dry_[size_t(now_ % kAhead)];
    std::copy(l, l + kTick, slot.begin()), std::copy(r, r + kTick, slot.begin() + kTick);
  }
  void clear() override {
    for (auto& x : held_) x.fill(0);
    for (auto& x : dry_) x.fill(0);
    needed_.fill(1), history_.fill(1), gain_ = smooth_ = 1;
  }
  Limiter() { clear(); }

 private:
  std::array<std::array<float, 2 * kTick>, kAhead + 1> held_;
  std::array<std::array<float, 2 * kTick>, kAhead> dry_;
  std::array<float, kAhead + 1> needed_;
  std::array<float, kAhead> history_;
  float smooth_ = 1, gain_ = 1;
  int64_t now_ = 0;
};

}  // namespace offscreen
