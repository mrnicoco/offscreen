// What a layer plays: a tone, noise, a synth with notes, or a recording.
#pragma once
#include <utility>
#include "setting.h"

namespace offscreen {

struct Source : Part {
  // Adds one tick of sound. Returns false when it is silent.
  virtual bool run(double t, float* l, float* r) = 0;
  // The same as `count` ticks from `tick` on, without sound. Filters start empty, so some real ticks must follow.
  virtual void skip(int64_t tick, int64_t count) = 0;
  virtual void restart() { Setting::restartAll(*this); }
  virtual bool over() const { return true; }  // whether a silent source stays silent
};

enum class Wave { sine, triangle, saw, square, noise };

inline float smoothEdge(double p, double step) {  // removes the harsh overtones of a sudden jump
  if (p < step) { double x = p / step; return float(x + x - x * x - 1); }
  if (p > 1 - step) { double x = (p - 1) / step; return float(x * x + x + x + 1); }
  return 0;
}
inline float waveAt(Wave w, double p, double step) {
  switch (w) {
    case Wave::sine: return float(std::sin(2 * kPi * p));
    case Wave::triangle: return float(1 - 4 * std::abs(p - 0.5));
    case Wave::saw: return float(2 * p - 1) - smoothEdge(p, step);
    case Wave::square: {
      double q = p + 0.5;
      if (q >= 1) q -= 1;
      return (p < 0.5 ? 1.f : -1.f) + smoothEdge(p, step) - smoothEdge(q, step);
    }
    default: return 0;
  }
}

// Shared by tones and noise.
struct Shaped : Source {
  Setting attack, hold, decay;
  void visit(const Visit& f) override {
    f("attack_s", attack, { 0.002f, 0, 600, "s" });
    f("hold_s", hold, { 0, 0, 3600, "s" });
    f("decay_s", decay, { 0, 0, 600, "s" });
  }

 protected:
  bool shape(double t) {  // gain at both ends of the tick
    attack.tick(t), hold.tick(t), decay.tick(t);
    from_ = to_;
    to_ = envelopeAt(t + kTickSeconds, attack.now(), hold.now(), decay.now());
    return from_ > 1e-6f || to_ > 1e-6f;
  }
  void restart() override { Source::restart(), from_ = to_ = 0; }
  float gain(int i) const { return from_ + (to_ - from_) * (float(i + 1) / kTick); }
  void skipShape(int64_t tick, int64_t count) {
    for (auto* s : { &attack, &hold, &decay }) s->skip(tick, count);
    if (count > 0) to_ = envelopeAt(double(tick + count) * kTickSeconds, attack.now(), hold.now(), decay.now());
  }

 private:
  float from_ = 0, to_ = 0;
};

struct Tone : Shaped {
  Wave wave = Wave::sine;
  Setting hz;
  void visit(const Visit& f) override {
    f("hz", hz, { 110, 0, 20000, "Hz" });
    Shaped::visit(f);
  }
  bool run(double t, float* l, float* r) override {
    hz.tick(t);
    bool on = shape(t);
    for (int i = 0; i < kTick; ++i) {
      double step = hz.at(i) / kRate;
      if (on) { float x = waveAt(wave, phase_, step) * gain(i); l[i] += x, r[i] += x; }
      if (t >= 0) { phase_ += step; phase_ -= std::floor(phase_); }
    }
    return on;
  }
  void skip(int64_t tick, int64_t count) override {
    skipShape(tick, count);
    int64_t first = std::max<int64_t>(tick, 0), end = tick + count;
    if (hz.fixed()) {
      hz.skip(tick, count);
      phase_ += double(hz.now()) / kRate * double(std::max<int64_t>(0, end - first) * kTick);
    } else {
      hz.skip(tick, std::min(first, end) - tick);
      for (int64_t i = first; i < end; ++i) hz.tick(double(i) * kTickSeconds), phase_ += hz.sum() / kRate;
    }
    phase_ -= std::floor(phase_);
  }
  void restart() override { Shaped::restart(), phase_ = 0; }

 private:
  double phase_ = 0;
};

struct Noise : Shaped {
  uint64_t seed = 1;
  bool pink = false;
  Setting width;
  void visit(const Visit& f) override {
    f("width", width, { 1, 0, 1, "" });
    Shaped::visit(f);
  }
  bool run(double t, float* l, float* r) override {
    width.tick(t);
    if (!shape(t)) return false;
    auto first = uint64_t(std::llround(t * kRate)) + (1ull << 40);
    for (int i = 0; i < kTick; ++i) {
      float a = randomAt(seed, 2 * (first + i)), b = randomAt(seed, 2 * (first + i) + 1);
      if (pink) a = colour(a, state_[0]), b = colour(b, state_[1]);
      l[i] += a * gain(i), r[i] += (a + (b - a) * width.at(i)) * gain(i);
    }
    return true;
  }
  void skip(int64_t tick, int64_t count) override { width.skip(tick, count), skipShape(tick, count); }
  void restart() override { Shaped::restart(), std::fill_n(&state_[0][0], 6, 0.f); }

 private:
  static float colour(float x, float* s) {  // -3 dB per octave (Paul Kellet's filter)
    s[0] = 0.99765f * s[0] + x * 0.0990460f;
    s[1] = 0.96300f * s[1] + x * 0.2965164f;
    s[2] = 0.57000f * s[2] + x * 1.0526913f;
    return (s[0] + s[1] + s[2] + x * 0.1848f) * 0.25f;
  }
  float state_[2][3] {};
};

struct Note {
  double start, length;
  float pitch, velocity;
  double written = 0;  // the length before the pedal holds the note
  int placement = -1;  // the one that it comes from, or -1
};

// The gain and fades of a piece of the timeline, in seconds from the start of its layer.
struct Shape {
  double start = -1e18, end = 1e18, fadeIn = 0, fadeOut = 0;
  float gain = 1;
  float at(double t) const {
    double g = 1;
    if (fadeIn > 0) g = std::min(g, std::max(0.0, (t - start) / fadeIn));
    if (fadeOut > 0) g = std::min(g, std::max(0.0, (end - t) / fadeOut));
    return gain * float(g);
  }
};
struct Placed {
  Shape shape;
  std::vector<std::string> layers;  // the drum pads that play, or all of them if it is empty
};

// What a player moves while playing, such as the pitch wheel or the pedal.
struct Control {
  std::string id;
  std::vector<std::pair<double, float>> points;  // seconds from the start of the layer, and the value from there on

  double release(double end, double last) const {  // when a note that ends at `end` stops, if this is the pedal
    float value = 0;
    for (auto& [time, v] : points) {
      if (time > end && value < 0.5f) return end;
      if (time > end && v < 0.5f) return time;
      value = v;
    }
    return value < 0.5f ? end : std::max(end, last);
  }
};

// A control jumps from value to value, so each jump becomes a glide of 10 ms, without clicks.
template <class F> void follow(Setting& s, const Control& c, float value, F convert) {
  for (size_t i = 0; i < c.points.size(); ++i) {
    auto& [time, to] = c.points[i];
    double room = i + 1 < c.points.size() ? c.points[i + 1].first - time : 1;
    s.curve.push_back({ CurvePoint::line, time, convert(value) });
    s.curve.push_back({ CurvePoint::hold, time + std::min(0.01, room), convert(to) });
    value = to;
  }
}

// What a track plays, whatever makes the sound.
struct Score {
  virtual ~Score() = default;
  std::vector<Note> notes;            // sorted by start
  std::vector<double> noteStarts;
  std::vector<Control> controls;
  std::vector<Placed> placements;
  int channel = 0, program = -1;      // only for MIDI files

  const Control* control(const std::string& id) const {
    for (auto& c : controls) if (c.id == id) return &c;
    return nullptr;
  }
};

// The controls that a synth and a sampler react to. The others are kept for modulators, for plugins and for MIDI files.
struct Performance {
  Setting bend, volume, expression, pan;

  void prepare(const std::vector<Control>& controls) {
    bend.start({ 0, -72, 72, "" }, 0), volume.start({ 0, -120, 0, "dB", true }, 0), expression.start({ 0, -120, 0, "dB", true }, 0), pan.start({ 0, -1, 1, "" }, 0);
    auto loudness = [](float x) { return 2 * gainToDb(x); };  // the usual response of a MIDI volume
    for (auto& c : controls) {
      if (c.id == "bend") follow(bend, c, 0, [](float x) { return x; });
      if (c.id == "cc7") follow(volume, c, c.points[0].second, loudness);
      if (c.id == "cc11") follow(expression, c, 1, loudness);
      if (c.id == "cc10") follow(pan, c, c.points[0].second, [](float x) { return std::clamp((x * 127 - 64) / 63, -1.f, 1.f); });
    }
  }
  template <class F> void each(F f) { for (auto* s : { &bend, &volume, &expression, &pan }) f(*s); }
  bool plain() const { return volume.fixed() && expression.fixed() && pan.fixed(); }
  void mix(const float* a, const float* b, float* l, float* r) const {
    for (int i = 0; i < kTick; ++i) {
      float g = volume.at(i) * expression.at(i), p = pan.at(i);
      l[i] += a[i] * g * std::min(1.f, 1 - p), r[i] += b[i] * g * std::min(1.f, 1 + p);
    }
  }
};

// The notes of a drum track. The layers inside it make the sound.
struct Drums : Source, Score {
  void visit(const Visit&) override {}
  bool run(double, float*, float*) override { return false; }
  void skip(int64_t, int64_t) override {}
};

struct Hit {
  int64_t start, stop;  // in ticks from the start of the layer
  float velocity;
  Shape shape;
};

// Plays a source again at every hit. Hits overlap, and after 16 of them the oldest one stops.
struct Hits : Source {
  static constexpr size_t kVoices = 16;
  static constexpr int kFade = 15;  // 5 ms
  struct Voice {
    std::unique_ptr<Source> source;
    size_t next = 0;                // the next hit of this voice
    int64_t start = 0;              // of the hit that it plays
    const Hit* hit = nullptr;
  };
  std::vector<Hit> hits;            // sorted by start
  std::vector<std::unique_ptr<Voice>> voices;

  void visit(const Visit& f) override { if (!voices.empty()) voices[0]->source->visit(f); }
  bool run(double t, float* l, float* r) override {
    int64_t tick = std::llround(t / kTickSeconds);
    bool sound = false;
    for (auto& v : voices) {
      while (v->next < hits.size() && hits[v->next].start <= tick) begin(*v);
      if (!v->hit) continue;
      float a[kTick] {}, b[kTick] {};
      bool on = v->source->run(double(tick - v->start) * kTickSeconds, a, b);
      float from = gain(*v, tick), to = gain(*v, tick + 1);
      for (int i = 0; i < kTick; ++i) {
        float g = from + (to - from) * (float(i + 1) / kTick);
        l[i] += a[i] * g, r[i] += b[i] * g;
      }
      if (to == 0 || (!on && v->source->over())) v->hit = nullptr;
      sound |= on;
    }
    return sound;
  }
  void restart() override { for (size_t i = 0; i < voices.size(); ++i) voices[i]->next = i, voices[i]->hit = nullptr; }
  void skip(int64_t tick, int64_t count) override {
    int64_t end = tick + count;
    for (auto& v : voices) {
      const Hit* last = nullptr;
      for (; v->next < hits.size() && hits[v->next].start < end; v->next += voices.size()) last = &hits[v->next];
      if (!last || last->stop + kFade <= end) continue;
      v->source->restart();
      v->hit = last, v->start = last->start;
      v->source->skip(0, end - last->start);
    }
  }

 private:
  void begin(Voice& v) {
    v.source->restart();
    v.hit = &hits[v.next], v.start = v.hit->start;
    v.next += voices.size();
  }
  static float gain(const Voice& v, int64_t tick) { return v.hit->velocity * v.hit->shape.at(double(tick) * kTickSeconds) * std::clamp(1 - float(tick - v.hit->stop) / kFade, 0.f, 1.f); }
};

struct Oscillator : Part {
  std::string id;
  Wave wave = Wave::saw;
  Setting level, semitones, fm;
  void visit(const Visit& f) override {
    f("level_db", level, { 0, -120, 24, "dB", true });
    f("semitones", semitones, { 0, -72, 72, "semitones" });
    f("fm", fm, { 0, 0, 32, "" });  // how much the previous oscillator bends this one
  }
};

struct Synth : Source, Score {
  static constexpr int kMaxOscillators = 4, kMaxUnison = 9;
  std::vector<std::unique_ptr<Oscillator>> oscillators;
  int unison = 1;
  uint64_t seed = 1;
  Setting pitch, detune, spread, attack, decay, sustain, release, glide;
  Setting cutoff, resonance, filterEnv, filterAttack, filterDecay;
  Performance performance;

  void visit(const Visit& f) override {
    f("pitch", pitch, { 0, -72, 72, "semitones" });
    f("detune_cents", detune, { 12, 0, 200, "cents" });
    f("spread", spread, { 0.7f, 0, 1, "" });
    f("glide_s", glide, { 0, 0, 10, "s" });
    f("attack_s", attack, { 0.005f, 0, 60, "s" });
    f("decay_s", decay, { 0.5f, 0.001f, 60, "s" });
    f("sustain", sustain, { 0.7f, 0, 1, "" });
    f("release_s", release, { 0.3f, 0.001f, 60, "s" });
    f("cutoff_hz", cutoff, { 20000, 20, 20000, "Hz" });
    f("resonance", resonance, { 0, 0, 0.98f, "" });
    f("filter_octaves", filterEnv, { 0, -10, 10, "octaves" });
    f("filter_attack_s", filterAttack, { 0.005f, 0, 60, "s" });
    f("filter_decay_s", filterDecay, { 0.5f, 0, 60, "s" });
  }
  void restart() override {
    visitAll([](Setting& s) { s.restart(); });
    voices_.clear(), next_ = 0;
  }
  bool over() const override { return next_ == notes.size(); }
  bool run(double t, float* l, float* r) override {
    tickSettings(t);
    begin(t);
    if (voices_.empty()) return false;
    if (performance.plain()) for (auto& v : voices_) play(v, t, l, r);
    else {
      float a[kTick] {}, b[kTick] {};
      for (auto& v : voices_) play(v, t, a, b);
      performance.mix(a, b, l, r);
    }
    forget();
    return true;
  }
  void skip(int64_t tick, int64_t count) override {
    int64_t end = tick + count, first = end;
    double target = double(end) * kTickSeconds;
    for (size_t i = next_; i < notes.size() && startTick(notes[i]) < end; ++i)
      if (lasts(notes[i], target)) { first = std::max(tick, startTick(notes[i])); break; }
    bool direct = glide.fixed() && glide.base() == 0;
    for (auto* s : { &pitch, &performance.bend, &detune, &attack, &decay, &sustain, &release }) direct &= s->fixed();
    for (auto& o : oscillators) direct &= o->semitones.fixed();
    if (direct) {
      visitAll([&](Setting& s) { s.skip(tick, count); });
      for (; next_ < notes.size() && startTick(notes[next_]) < end; ++next_)
        if (lasts(notes[next_], target)) voices_.push_back(voiceAt(startTick(notes[next_]), end));
    } else {  // the pitch moves, so its whole path counts for the notes that are still heard at the end
      visitAll([&](Setting& s) { s.skip(tick, first - tick); });
      for (; next_ < notes.size() && startTick(notes[next_]) < first; ++next_) {}
      for (int64_t i = first; i < end; ++i) {
        double t = double(i) * kTickSeconds;
        tickSettings(t);
        begin(t, target);
        for (auto& v : voices_) shape(v, t), drift(v);
      }
    }
    forget();
  }

 private:
  struct Voice {
    Note note;
    float env = 0, pitch = 0, g = 0;
    bool attacking = true, fresh = true;
    double phase[kMaxOscillators][kMaxUnison] {}, step[kMaxOscillators][kMaxUnison] {};
    uint64_t noise = 0;
    Svf filter[2];
  };

  void tickSettings(double t) {
    visitAll([&](Setting& s) { s.tick(t); });
  }
  template <class F> void visitAll(F f) {
    for (auto& o : oscillators) f(o->level), f(o->semitones), f(o->fm);
    for (auto* s : { &pitch, &detune, &spread, &attack, &decay, &sustain, &release, &glide, &cutoff, &resonance,
                     &filterEnv, &filterAttack, &filterDecay }) f(*s);
    performance.each(f);
  }
  static int64_t startTick(const Note& n) { return int64_t(std::floor(n.start / kTickSeconds - 0.5)) + 1; }
  bool lasts(const Note& n, double target) const { return n.start + n.length + 2 * std::max(release.now(), release.base()) >= target; }
  void begin(double t, double target = -1) {
    int64_t tick = std::llround(t / kTickSeconds);
    for (; next_ < notes.size() && startTick(notes[next_]) <= tick; ++next_)
      if (lasts(notes[next_], target)) voices_.push_back(voice());
  }
  Voice voice() const {  // for the next note
    Voice v;
    v.note = notes[next_];
    v.pitch = glide.now() > 0 && next_ ? notes[next_ - 1].pitch : v.note.pitch;
    v.noise = (uint64_t(next_) + 1) << 32;
    for (size_t o = 0; o < oscillators.size(); ++o)
      for (int u = 0; u < unison; ++u)
        v.phase[o][u] = unison > 1 ? 0.5 + 0.5 * randomAt(seed, next_ * 64 + o * 16 + u) : 0;
    return v;
  }
  // The voice of the next note as it is at tick `end`, when nothing bends its pitch or its envelope.
  Voice voiceAt(int64_t start, int64_t end) const {
    Voice v = voice();
    int64_t stop = std::max(start, int64_t(std::ceil((v.note.start + v.note.length) / kTickSeconds - 1e-6)));
    int64_t held = std::min(end, stop) - start, let = end - start - held;
    int64_t rising = attack.now() > 0 ? int64_t(std::ceil(attack.now() / kTickSeconds - 1e-4)) : 1;
    if (held < rising) v.env = float(std::min(1.0, double(held) * kTickSeconds / double(attack.now())));
    else {
      v.attacking = false;
      v.env = sustain.now() + (1 - sustain.now()) * float(std::exp(-6.9078 * kTickSeconds * double(held - rising) / decay.now()));
    }
    v.env *= float(std::exp(-6.9078 * kTickSeconds * double(let) / release.now()));
    if (let > 0 && v.env < 1e-5f) v.env = -1;
    for (size_t o = 0; o < oscillators.size(); ++o)
      for (int u = 0; u < unison; ++u) {
        double step = v.step[o][u] = stepOf(v, *oscillators[o], u);
        v.phase[o][u] += step * double((end - start) * kTick), v.phase[o][u] -= std::floor(v.phase[o][u]);
      }
    v.noise += noisePerTick() * uint64_t(end - start);
    v.g = filterAt(v, double(end - 1) * kTickSeconds);
    v.fresh = end == start;
    return v;
  }
  uint64_t noisePerTick() const {
    return uint64_t(kTick * unison) * uint64_t(std::count_if(oscillators.begin(), oscillators.end(), [](auto& o) { return o->wave == Wave::noise; }));
  }
  float place(int u) const { return unison > 1 ? 2.f * u / (unison - 1) - 1 : 0; }
  double stepOf(const Voice& v, const Oscillator& osc, int u) const {
    double hz = 440 * std::exp2((v.pitch + pitch.now() + performance.bend.now() + osc.semitones.now() + place(u) * detune.now() / 100 - 69) / 12);
    return std::min(0.45, hz / kRate);
  }
  float filterAt(const Voice& v, double t) const {
    float open = filterEnv.now() == 0 ? 0 : filterEnv.now() * envelopeAt(t - v.note.start, filterAttack.now(), 0, filterDecay.now());
    return Svf::g(cutoff.now() * std::exp2(open));
  }
  void forget() {
    voices_.erase(std::remove_if(voices_.begin(), voices_.end(), [](const Voice& v) { return v.env < 0; }), voices_.end());
  }
  bool shape(Voice& v, double t) const {  // moves the envelope and the glide by one tick, and tells if the note is held
    bool held = t < v.note.start + v.note.length;
    if (!held) v.env *= float(std::exp(-6.9078 * kTickSeconds / release.now()));
    else if (v.attacking) {
      v.env += attack.now() > 0 ? float(kTickSeconds / attack.now()) : 1.f;
      if (v.env >= 1) v.env = 1, v.attacking = false;
    } else v.env += (sustain.now() - v.env) * float(1 - std::exp(-6.9078 * kTickSeconds / decay.now()));

    if (glide.now() > 0) v.pitch += (v.note.pitch - v.pitch) * float(1 - std::exp(-4 * kTickSeconds / glide.now()));
    else v.pitch = v.note.pitch;
    return held;
  }
  void drift(Voice& v) const {  // moves the oscillators by one tick without sound
    for (size_t o = 0; o < oscillators.size(); ++o)
      for (int u = 0; u < unison; ++u) {
        double to = stepOf(v, *oscillators[o], u), from = v.fresh ? to : v.step[o][u];
        v.phase[o][u] += kTick * from + (kTick + 1) / 2.0 * (to - from), v.phase[o][u] -= std::floor(v.phase[o][u]);
        v.step[o][u] = to;
      }
    v.noise += noisePerTick(), v.fresh = false;
    if (v.env >= 0 && v.env < 1e-5f && !v.attacking) v.env = -1;
  }
  void play(Voice& v, double t, float* L, float* R) {
    float from = v.env;
    bool held = shape(v, t);
    float g = filterAt(v, t);
    if (v.fresh) v.g = g;
    float g0 = v.g, k = 2 - 2 * resonance.now();
    bool filtering = cutoff.now() < 19999 || filterEnv.now() != 0;

    float l[kTick] {}, r[kTick] {}, bend[kMaxUnison][kTick] {};
    float share = 1 / std::sqrt(float(unison));
    for (size_t o = 0; o < oscillators.size(); ++o) {
      auto& osc = *oscillators[o];
      bool bendsNext = o + 1 < oscillators.size() && (oscillators[o + 1]->fm.now() > 0 || oscillators[o + 1]->fm.before() > 0);
      for (int u = 0; u < unison; ++u) {
        double to = stepOf(v, osc, u), step = v.fresh ? to : v.step[o][u], grow = (to - step) / kTick;
        float side = place(u) * spread.now(), gl = std::min(1.f, 1 - side) * share, gr = std::min(1.f, 1 + side) * share;
        double p = v.phase[o][u];
        for (int i = 0; i < kTick; ++i) {
          step += grow;
          double q = p;
          if (osc.fm.now() > 0 || osc.fm.before() > 0) { q += osc.fm.at(i) * bend[u][i] / (2 * kPi); q -= std::floor(q); }
          float x = osc.wave == Wave::noise ? randomAt(seed + o, v.noise++) : waveAt(osc.wave, q, step);
          bend[u][i] = bendsNext ? x * osc.level.at(i) : 0;
          x *= osc.level.at(i);
          if (!bendsNext) l[i] += x * gl, r[i] += x * gr;  // an oscillator that bends the next one is not heard itself
          p += step;
          if (p >= 1) p -= 1;
        }
        v.phase[o][u] = p, v.step[o][u] = to;
      }
    }
    float env = v.env;
    if (v.note.placement >= 0) {
      auto& shape = placements[size_t(v.note.placement)].shape;
      from *= shape.at(t), env *= shape.at(t + kTickSeconds);
    }
    for (int i = 0; i < kTick; ++i) {
      float x = float(i + 1) / kTick, gain = (from + (env - from) * x) * v.note.velocity;
      if (filtering) {
        float gi = g0 + (g - g0) * x;
        l[i] = v.filter[0].run(l[i], gi, k).low, r[i] = v.filter[1].run(r[i], gi, k).low;
      }
      L[i] += l[i] * gain, R[i] += r[i] * gain;
    }
    v.g = g, v.fresh = false;
    if (!held && v.env < 1e-5f) v.env = -1;  // finished
  }

  std::vector<Voice> voices_;
  size_t next_ = 0;
};

struct Recording {
  int rate = kRate;
  std::vector<float> samples[2];  // the second is empty if both sides are the same
  size_t frames = 0;  // if only its length is known
  const std::vector<float>& side(int i) const { return samples[i && !samples[1].empty()]; }
  size_t length() const { return std::max(frames, samples[0].size()); }
};

// Reads between samples, with a filter that also narrows when a recording is sped up.
class Resampler {
 public:
  static constexpr int kTaps = 32;
  static const float* tableFor(double speed) { return tables()[size_t(std::clamp(int(std::ceil(std::log2(std::max(speed, 1.0)) * 3)), 0, kTables - 1))].data(); }
  // The weights of the samples from `floor(position) - kTaps / 2 + 1` on.
  static void weigh(double part, const float* table, float* w) {
    double place = part * kSteps;
    int row = int(place);
    float mix = float(place - row);
    const float *a = &table[size_t(row) * kTaps], *b = a + kTaps;
    for (int i = 0; i < kTaps; ++i) w[i] = a[i] + (b[i] - a[i]) * mix;
  }
  static float read(const std::vector<float>& x, double position, double speed, bool loop) {
    auto whole = int64_t(std::floor(position));
    double part = position - double(whole);
    auto size = int64_t(x.size());
    if (part == 0 && speed == 1) return at(x, whole, size, loop);
    float w[kTaps], sum = 0;
    weigh(part, tableFor(speed), w);
    for (int i = 0; i < kTaps; ++i) sum += at(x, whole + i - kTaps / 2 + 1, size, loop) * w[i];
    return sum;
  }

 private:
  static constexpr int kSteps = 256, kTables = 10;
  static float at(const std::vector<float>& x, int64_t i, int64_t size, bool loop) {
    if (loop) i = ((i % size) + size) % size;
    return i >= 0 && i < size ? x[size_t(i)] : 0;
  }
  static const std::vector<std::vector<float>>& tables() {
    static const auto all = [] {
      std::vector<std::vector<float>> out;
      for (int n = 0; n < kTables; ++n) {
        double cut = 0.94 * std::exp2(-n / 3.0);
        std::vector<float> t(size_t(kTaps) * (kSteps + 1));
        for (int s = 0; s <= kSteps; ++s) {
          double total = 0;
          float* row = &t[size_t(s) * kTaps];
          for (int i = 0; i < kTaps; ++i) {
            double d = i - kTaps / 2 + 1 - double(s) / kSteps, a = kPi * d * cut, w = d / (kTaps / 2);
            double window = std::abs(w) >= 1 ? 0 : 0.42 + 0.5 * std::cos(kPi * w) + 0.08 * std::cos(2 * kPi * w);
            double v = (std::abs(a) < 1e-9 ? 1 : std::sin(a) / a) * window;
            row[i] = float(v), total += v;
          }
          for (int i = 0; i < kTaps; ++i) row[i] = float(row[i] / total);
        }
        out.push_back(std::move(t));
      }
      return out;
    }();
    return all;
  }
};

struct Player : Source {
  std::shared_ptr<const Recording> recording;
  bool loop = false;
  Setting speed, offset, length, fadeIn, fadeOut;
  void visit(const Visit& f) override {
    f("speed", speed, { 1, 0, 8, "x" });
    f("offset_s", offset, { 0, 0, 36000, "s" });
    f("length_s", length, { 0, 0, 36000, "s" });  // 0 plays to the end
    f("fade_in_s", fadeIn, { 0, 0, 600, "s" });
    f("fade_out_s", fadeOut, { 0.005f, 0, 600, "s" });
  }
  bool run(double t, float* l, float* r) override {
    tickSettings(t);
    if (t < -kTickSeconds / 2) return false;
    if (position_ < 0) position_ = double(offset.now()) * recording->rate, gain_ = gain(t);
    float to = gain(t + kTickSeconds), from = std::exchange(gain_, to);
    double ratio = double(recording->rate) / kRate;
    bool on = (from > 0 || to > 0) && !recording->samples[0].empty() && (loop || position_ < double(recording->length()) + 32);
    for (int i = 0; i < kTick; ++i) {
      double step = speed.at(i) * ratio;
      if (on) {
        float g = from + (to - from) * (float(i + 1) / kTick);
        l[i] += Resampler::read(recording->side(0), position_, step, loop) * g;
        r[i] += Resampler::read(recording->side(1), position_, step, loop) * g;
      }
      position_ += step;
    }
    return on;
  }
  void skip(int64_t tick, int64_t count) override {
    int64_t first = std::clamp<int64_t>(0, tick, tick + count), end = tick + count;
    for (auto* s : { &offset, &length, &fadeIn, &fadeOut }) s->skip(tick, count);
    speed.skip(tick, speed.fixed() ? count : first - tick);
    if (first == end) return;
    if (position_ < 0) position_ = double(offset.now()) * recording->rate;
    double ratio = double(recording->rate) / kRate;
    if (speed.fixed()) position_ += speed.now() * ratio * double((end - first) * kTick);
    else for (int64_t i = first; i < end; ++i) speed.tick(double(i) * kTickSeconds), position_ += speed.sum() * ratio;
    gain_ = gain(double(end) * kTickSeconds);
  }
  void restart() override { Source::restart(), position_ = -1, gain_ = 1; }

 private:
  void tickSettings(double t) { for (auto* s : { &speed, &offset, &length, &fadeIn, &fadeOut }) s->tick(t); }
  float gain(double t) const {
    float g = fadeIn.now() > 0 ? float(std::clamp(t / fadeIn.now(), 0.0, 1.0)) : 1.f;
    if (length.now() > 0) {
      double left = length.now() - t;
      g *= left <= 0 ? 0.f : fadeOut.now() > 0 ? float(std::min(1.0, left / fadeOut.now())) : 1.f;
    }
    return g;
  }
  double position_ = -1;
  float gain_ = 1;
};

}  // namespace offscreen
