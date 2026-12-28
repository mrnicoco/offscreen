#include "sampler.h"
#include <map>
#include <set>

namespace offscreen {
namespace {

constexpr double kCut = 0.01;       // seconds that a sound takes to stop when another one takes its place
constexpr double kTouching = 0.005; // notes with a smaller gap between them count as tied

int64_t tickFrom(double seconds) { return int64_t(std::ceil(std::min(seconds, 1e12) / kTickSeconds - 1e-6)); }

float adsr(double since, double until, float attack, float hold, float decay, float sustain, float release) {
  auto held = [&](double x) {
    if (x < attack) return std::max(0.f, float(x / attack));
    double after = x - attack - hold;
    return after <= 0 ? 1.f : sustain + (1 - sustain) * float(std::exp(-6.9078 * after / decay));
  };
  return since <= until ? held(since) : held(until) * float(std::exp(-6.9078 * (since - until) / release));
}

// How much a zone sounds for a velocity, or for a control that goes through its velocities. Two zones that fade over in
// the same range are as loud together as each one alone.
float within(const Zone& z, float x, float least) {
  auto part = [](float x) { return std::sqrt(std::clamp(x, 0.f, 1.f)); };
  float g = 1;
  if (z.soft > 0 || z.softIn > 0) {
    if (z.softIn >= 2 * least && z.softIn > 0) g *= part((x - z.soft) / z.softIn);
    else if (least > 0) g *= part((x - z.soft + least) / (2 * least));
    else if (x < z.soft) g = 0;
  }
  if (z.loud < 1 || z.loudOut > 0) {
    if (z.loudOut >= 2 * least && z.loudOut > 0) g *= part((z.loud - x) / z.loudOut);
    else if (least > 0) g *= part((z.loud + least - x) / (2 * least));
    else if (x >= z.loud && z.loud < 1) g = 0;
  }
  return g;
}

}  // namespace

// ---- A recording and its loop

Strip::Strip(const Zone& z) {
  if (!z.recording || z.recording->side(0).empty()) return;
  l_ = z.recording->side(0).data(), r_ = z.recording->side(1).data();
  size_ = int64_t(z.recording->side(0).size());
  end_ = z.end > 0 ? std::min(z.end, size_) : size_;
  start_ = std::min(z.start, end_ - 1);
  reverse_ = z.reverse, cut_ = reverse_ ? start_ > 0 : end_ < size_;
  int64_t from = std::max(z.loop.from, start_), to = std::min(z.loop.to, end_);
  if (z.loop.to <= z.loop.from || to - from < 2) return;
  from_ = reverse_ ? start_ + end_ - to : from, length_ = to - from;
  alternate_ = z.loop.alternate, untilRelease_ = z.loop.untilRelease;
  fade_ = alternate_ ? 0 : std::clamp<int64_t>(z.loop.fade, 0, std::min(length_, from_ - (reverse_ ? start_ : 0)));
}

void Strip::one(int64_t i, float& l, float& r) const {
  auto file = [&](int64_t j) { return reverse_ ? start_ + end_ - 1 - j : j; };
  auto get = [&](const float* x, int64_t j) { return j >= 0 && j < size_ ? x[j] : 0.f; };
  int64_t turn = turnAt(i), j = i - turn * length_;
  if (alternate_ && turn < turns_ && (turn & 1)) j = from_ + length_ - 1 - (j - from_);
  l = get(l_, file(j)), r = get(r_, file(j));
  if (fade_ > 0 && turn < turns_ && j >= from_ + length_ - fade_) {
    float x = (float(j - (from_ + length_ - fade_)) + 0.5f) / float(fade_);
    l += (get(l_, file(j - length_)) - l) * x, r += (get(r_, file(j - length_)) - r) * x;
  }
}

void Strip::read(double position, const float* table, float& l, float& r) const {
  constexpr int n = Resampler::kTaps;
  auto whole = int64_t(std::floor(position));
  double part = position - double(whole);
  if (part == 0 && table == Resampler::tableFor(1)) return one(whole, l, r);
  int64_t first = whole - n / 2 + 1, last = first + n - 1, turn = turnAt(first);
  const float *a, *b;
  float gathered[2][n];
  // Most of the time the samples lie side by side in the file.
  bool simple = !reverse_ && turnAt(last) == turn && !(alternate_ && turn > 0) && (fade_ == 0 || turn >= turns_ || last - turn * length_ < from_ + length_ - fade_);
  int64_t at = first - turn * length_;
  if (simple && at >= 0 && at + n <= size_) a = l_ + at, b = r_ + at;
  else {
    for (int i = 0; i < n; ++i) one(first + i, gathered[0][i], gathered[1][i]);
    a = gathered[0], b = gathered[1];
  }
  float w[n], x[4] {}, y[4] {};
  Resampler::weigh(part, table, w);
  auto sum = [&](const float* from, float* four) {  // four sums side by side, which a processor can do at once
    for (int i = 0; i < n; i += 4) for (int k = 0; k < 4; ++k) four[k] += from[i + k] * w[i + k];
    return (four[0] + four[1]) + (four[2] + four[3]);
  };
  l = sum(a, x);
  if (!mono()) r = sum(b, y);
}

void Strip::release(double position) {
  if (!loops() || !untilRelease_) return;
  auto i = int64_t(position);
  int64_t turn = turnAt(i), left = i - turn * length_;
  // A turn that has begun to fade over, or that runs backwards, is finished first.
  bool busy = (fade_ > 0 && left >= from_ + length_ - fade_) || (alternate_ && (turn & 1));
  turns_ = turn + busy;
}

// ---- Choosing the recordings

void Sampler::cast() {
  starts_.clear();
  struct Event { double time; int kind; size_t note; };  // 0 lets go, 1 lifts the pedal, 2 presses it, 3 plays
  std::vector<Event> events;
  for (size_t i = 0; i < notes.size(); ++i) events.push_back({ notes[i].start, 3, i }), events.push_back({ notes[i].start + notes[i].length, 0, i });
  if (auto* pedal = control("cc64")) {
    bool down = false;
    for (auto& [time, value] : pedal->points) if ((value >= 0.5f) != down) down = !down, events.push_back({ time, down ? 2 : 1, 0 });
  }
  std::stable_sort(events.begin(), events.end(), [](auto& a, auto& b) { return a.time != b.time ? a.time < b.time : a.kind < b.kind; });

  std::set<int> switches;
  int current = firstKey;
  std::vector<std::array<std::vector<Zone*>, 128>> keys(groups.size());
  for (size_t g = 0; g < groups.size(); ++g) {
    if (groups[g]->key >= 0) { switches.insert(groups[g]->key); if (current < 0) current = groups[g]->key; }
    for (auto& z : groups[g]->zones) for (int k = std::max(0, z->low); k <= std::min(127, z->high); ++k) keys[g][size_t(k)].push_back(z.get());
  }
  std::map<std::pair<size_t, int>, std::pair<int, int>> rounds;  // how often a key was played, and the last take
  std::vector<int> switched(notes.size(), current);
  std::vector<size_t> sounding;
  auto stop = [&](Start& s, double time, bool tied) { if (time < s.cut) s.cut = time, s.tiedCut = tied; };
  auto endOf = [&](const Start& s) { return std::min(s.cut, s.note.end + s.group->release_.base()); };

  auto start = [&](size_t g, int key, Press note, double held, int placement, float from, bool tied) {
    auto& group = *groups[g];
    std::vector<Zone*> chosen;
    int takes = 0;
    bool moving = !group.dynamics.empty() && group.played;
    for (auto* z : keys[g][size_t(key)])
      if (moving || within(*z, note.velocity, 0) > 0) chosen.push_back(z), takes = std::max(takes, z->round);
    int take = 0;
    if (takes > 0) {
      auto& [count, last] = rounds[{ g, key }];
      take = count % takes + 1;
      if (group.randomRounds && takes > 1) {  // any of the others
        int step = int((randomAt(seed + g, (uint64_t(key) << 32) + uint64_t(count)) + 1) / 2 * float(count ? takes - 1 : takes));
        take = count ? (last - 1 + 1 + step) % takes + 1 : step + 1;
      }
      ++count, last = take;
    }
    for (auto* z : chosen) {
      if (z->round > 0 && z->round != take) continue;
      Start s { &group, z, note, held };
      s.gain = z->gain * (moving ? 1 : within(*z, note.velocity, 0)), s.from = from, s.placement = placement, s.tied = tied;
      if (z->keyIn > 0) s.gain *= std::sqrt(std::clamp(float(key - z->low + 1) / (z->keyIn + 1), 0.f, 1.f));
      if (z->keyOut > 0) s.gain *= std::sqrt(std::clamp(float(z->high - key + 1) / (z->keyOut + 1), 0.f, 1.f));
      sounding.push_back(starts_.size()), starts_.push_back(s);
    }
  };

  const Note* before = nullptr;       // the note played last
  for (auto& e : events) {
    size_t known = starts_.size();
    if (e.kind == 1 || e.kind == 2) {
      for (size_t g = 0; g < groups.size(); ++g) {
        auto& group = *groups[g];
        if (group.muted || group.on != (e.kind == 2 ? ZoneGroup::pedalDown : ZoneGroup::pedalUp) || group.zones.empty()) continue;
        Press note { e.time, kNever, group.zones[0]->root, 1, notes.size() + uint64_t(&e - events.data()) };
        start(g, std::clamp(group.zones[0]->low, 0, 127), note, 0, -1, -1, false);
      }
    } else {
      auto& n = notes[e.note];
      int key = int(std::lround(n.pitch));
      if (key < 0 || key > 127) continue;
      Press note { n.start, n.start + n.length, n.pitch, std::clamp(n.velocity, 0.f, 1.f), e.note };
      if (e.kind == 3) {
        if (switches.count(key)) { current = key, switched[e.note] = -1; continue; }  // it only switches
        switched[e.note] = current;
        bool held = before && before->start < n.start && std::lround(before->pitch) != key && before->start + before->written > n.start - kTouching;
        bool tied = voicing == legato && held;
        if (voicing != poly)
          for (size_t i : sounding) if (starts_[i].group->on != ZoneGroup::release && starts_[i].note.end > n.start - kTouching) stop(starts_[i], n.start, tied);
        for (size_t g = 0; g < groups.size(); ++g) {
          auto& group = *groups[g];
          if (group.muted || (group.key >= 0 && group.key != current)) continue;
          if (group.on != ZoneGroup::press && group.on != (held ? ZoneGroup::legato : ZoneGroup::first)) continue;
          auto own = note;
          if (group.oneShot) own.end = kNever;
          start(g, key, own, 0, n.placement, before && (tied || voicing != legato) ? before->pitch : -1, tied);
        }
        before = &n;
      } else if (switched[e.note] >= 0 || switches.empty()) {
        for (size_t g = 0; g < groups.size(); ++g) {
          auto& group = *groups[g];
          if (group.muted || group.on != ZoneGroup::release || (group.key >= 0 && group.key != switched[e.note])) continue;
          auto own = note;
          own.start = note.end, own.end = kNever;
          start(g, key, own, n.length, n.placement, -1, false);
        }
      }
    }
    if (starts_.size() == known) continue;
    // What the new sounds stop: others of their choke group, and the oldest if there are too many.
    std::set<std::string> chokes;
    for (size_t i = known; i < starts_.size(); ++i) if (!starts_[i].group->choke.empty()) chokes.insert(starts_[i].group->choke);
    for (size_t i : sounding) if (i < known && chokes.count(starts_[i].group->choke)) stop(starts_[i], e.time, false);
    sounding.erase(std::remove_if(sounding.begin(), sounding.end(), [&](size_t i) { return endOf(starts_[i]) <= e.time; }), sounding.end());
    auto keep = [&](size_t most, const ZoneGroup* group) {
      size_t count = 0;
      for (size_t i : sounding) count += !group || starts_[i].group == group;
      for (size_t i : sounding) {
        if (count <= most || i >= known) break;
        if (!group || starts_[i].group == group) stop(starts_[i], e.time, false), --count;
      }
    };
    for (auto& g : groups) if (g->limit > 0) keep(size_t(g->limit), g.get());
    keep(size_t(limit), nullptr);
  }
}

std::vector<Zone*> Sampler::played() const {
  std::set<Zone*> known;
  std::vector<Zone*> out;
  for (auto& s : starts_) if (known.insert(s.zone).second) out.push_back(s.zone);
  return out;
}

// ---- Playing

template <class F> void Sampler::visitAll(F f) {
  visit([&](const char*, Setting& s, Spec) { f(s); });
  performance.each(f);
  for (auto& g : groups) {
    g->visit([&](const char*, Setting& s, Spec) { f(s); });
    if (g->played) f(g->dynamic);
  }
}

void Sampler::restart() {
  visitAll([](Setting& s) { s.restart(); });
  voices_.clear(), next_ = 0;
}

bool Sampler::run(double t, float* l, float* r) {
  visitAll([&](Setting& s) { s.tick(t); });
  begin(t);
  if (voices_.empty()) return false;
  if (performance.plain()) for (auto& v : voices_) play(v, t, l, r);
  else {
    float a[kTick] {}, b[kTick] {};
    for (auto& v : voices_) play(v, t, a, b);
    performance.mix(a, b, l, r);
  }
  voices_.erase(std::remove_if(voices_.begin(), voices_.end(), [](auto& v) { return v.done; }), voices_.end());
  return true;
}

void Sampler::skip(int64_t tick, int64_t count) {
  int64_t end = tick + count, first = end;
  double target = double(end) * kTickSeconds;
  if (direct()) {
    visitAll([&](Setting& s) { s.skip(tick, count); });
    for (; next_ < starts_.size() && starts_[next_].tick() < end; ++next_) {
      auto& s = starts_[next_];
      if (ends(s) < target) continue;
      auto v = voice(s, double(s.tick()) * kTickSeconds);
      if (v.strip) jump(v, end);
      if (v.strip && !v.done) voices_.push_back(std::move(v));
    }
  } else {  // the pitch or the speed moves, so the whole path of the notes that are still heard counts
    for (size_t i = next_; i < starts_.size() && starts_[i].tick() < end; ++i)
      if (ends(starts_[i]) >= target) { first = std::max(tick, starts_[i].tick()); break; }
    visitAll([&](Setting& s) { s.skip(tick, first - tick); });
    for (; next_ < starts_.size() && starts_[next_].tick() < first; ++next_) {}
    for (int64_t i = first; i < end; ++i) {
      double t = double(i) * kTickSeconds;
      visitAll([&](Setting& s) { s.tick(t); });
      begin(t, target);
      for (auto& v : voices_) drift(v, t);
    }
  }
  for (auto& v : voices_) settle(v, target);
  voices_.erase(std::remove_if(voices_.begin(), voices_.end(), [](auto& v) { return v.done; }), voices_.end());
}

bool Sampler::direct() const {
  bool all = glide.fixed() && glide.base() == 0 && pitch.fixed() && performance.bend.fixed() && legatoSkip.fixed();
  for (auto& g : groups) for (auto* s : { &g->pitch, &g->tracking, &g->speed, &g->offset, &g->grain }) all &= s->steady();
  return all;
}

double Sampler::ends(const Start& s) const {
  auto& g = *s.group;
  double end = std::min(s.cut + 0.02 + (s.tiedCut ? double(std::max(legatoFade.now(), legatoFade.base())) : 0.0), s.note.end + 2 * double(std::max({ g.release_.of(s.note, s.note.end), g.release_.base(), 0.01f })));
  bool loops = s.zone->loop.to > s.zone->loop.from && s.note.end < kNever;
  // Without a loop it ends with its recording, which can last longer if its pitch goes down, but hardly 16 times.
  if (!loops && g.mode == ZoneGroup::resample && s.zone->recording)
    end = std::min(end, s.note.start + 16 * std::exp2(std::max(0.0, double(s.zone->root - s.note.pitch)) * std::max(1.0, double(g.tracking.base())) / 12) * double(s.zone->recording->length()) / s.zone->recording->rate + 1);
  return end;
}

Sampler::Voice Sampler::voice(const Start& s, double t) const {
  Voice v;
  v.start = &s, v.strip = Strip(*s.zone);
  if (!v.strip) return v;
  auto& g = *s.group;
  double first = g.offset.of(s.note, t) + (s.tied ? legatoSkip.now() : 0.f), rate = s.zone->recording->rate;
  v.first = v.at = v.natural = double(s.zone->start) + std::round(first * rate);
  v.grain = std::max<int64_t>(4, std::llround(g.grain.of(s.note, t) / 2000 / kTickSeconds)) * kTick;
  if (s.note.end >= kNever) v.strip.release(-1), v.let = true;
  return v;
}

void Sampler::begin(double t, double target) {
  int64_t tick = std::llround(t / kTickSeconds);
  for (; next_ < starts_.size() && starts_[next_].tick() <= tick; ++next_)
    if (ends(starts_[next_]) >= target)
      if (auto v = voice(starts_[next_], t); v.strip) voices_.push_back(std::move(v));
}

double Sampler::stepOf(const Voice& v, double t) const {
  auto &s = *v.start;
  auto& g = *s.group;
  double key = s.note.pitch;
  if (glide.now() > 0 && s.from >= 0) key += (s.from - key) * std::exp(-4 * std::max(0.0, t - s.note.start) / glide.now());
  double semitones = (key - s.zone->root) * g.tracking.of(s.note, t) + s.zone->tune + g.pitch.of(s.note, t) + pitch.now() + performance.bend.now();
  return std::min(64.0, std::exp2(semitones / 12) * s.zone->recording->rate / kRate);
}

// Where a zone that follows the tempo is at a moment.
double Sampler::placeAt(const Voice& v, double t) const {
  auto& z = *v.start->zone;
  double end = z.end > 0 ? double(z.end) : double(z.recording->length());
  return v.first + (beats(t) - beats(double(v.start->tick()) * kTickSeconds)) / z.beats * (end - double(z.start));
}

// In "tone", a grain starts at the same point of the wave as the grain before it has reached, so that they add up.
void Sampler::sow(Voice& v, double at, double natural) const {
  auto &s = *v.start;
  auto& g = *s.group;
  auto& grain = v.grains[v.count % 2];
  grain.on = at < v.strip.end();
  if (float ms = g.scatter.of(s.note, s.note.start); ms > 0) at += (double(randomAt(s.note.index + 77, uint64_t(v.count))) + 1) / 2 * ms / 1000 * s.zone->recording->rate;
  if (g.mode == ZoneGroup::tone) {
    double wave = s.zone->recording->rate / (440 * std::exp2((s.zone->root - s.zone->tune - 69) / 12));
    at = natural + std::round((at - natural) / wave) * wave;
  }
  grain.at = at, ++v.count;
}

void Sampler::drift(Voice& v, double t) const {
  auto &s = *v.start;
  auto& g = *s.group;
  int64_t tick = std::llround(t / kTickSeconds);
  if (!v.let && tick >= tickFrom(s.note.end)) v.strip.release(v.at), v.let = true;
  double to = stepOf(v, t), from = v.fresh ? to : v.step, moved = kTick * from + (kTick + 1) / 2.0 * (to - from);
  if (g.mode == ZoneGroup::resample) v.at += moved;
  else {
    if (s.zone->beats > 0) v.at = placeAt(v, t);
    if (v.age % v.grain == 0) sow(v, v.at, v.natural);
    for (auto& grain : v.grains) grain.at += moved;
    v.natural += moved;
    if (s.zone->beats <= 0) v.at += kTick * double(g.speed.of(s.note, t)) * s.zone->recording->rate / kRate;
  }
  v.age += kTick, v.step = to, v.fresh = false;
}

void Sampler::jump(Voice& v, int64_t end) const {
  auto &s = *v.start;
  auto& g = *s.group;
  int64_t begun = s.tick(), n = (end - begun) * kTick;
  double t = double(end - 1) * kTickSeconds, step = stepOf(v, t), pace = g.mode == ZoneGroup::resample ? step : double(g.speed.of(s.note, t)) * s.zone->recording->rate / kRate;
  auto place = [&](int64_t age) { return g.mode != ZoneGroup::resample && s.zone->beats > 0 ? placeAt(v, double(begun) * kTickSeconds + double(age) / kRate) : v.first + pace * double(age); };
  if (int64_t let = tickFrom(s.note.end); !v.let && let < end) v.strip.release(place((let - begun) * kTick)), v.let = true;
  if (g.mode != ZoneGroup::resample && n > 0) {
    int64_t last = (n - 1) / v.grain;
    for (int64_t k = std::max<int64_t>(0, last - 1); k <= last; ++k) {
      v.count = k;
      sow(v, place(k * v.grain), v.first + step * double(k * v.grain));
      v.grains[k % 2].at += step * double(n - k * v.grain);
    }
  }
  v.at = place(n), v.natural = v.first + step * double(n), v.age = n, v.step = step, v.fresh = n == 0;
}

void Sampler::gains(const Voice& v, double t, float& l, float& r) const {
  auto &s = *v.start;
  auto &g = *s.group;
  auto& n = s.note;
  float x = adsr(t - n.start, n.end - n.start, g.attack.of(n, t), g.hold.of(n, t), g.decay.of(n, t), g.sustain.of(n, t), g.release_.of(n, t));
  float touch = g.touch.of(n, t);
  x *= s.gain * g.level.of(n, t) * (1 - touch + touch * n.velocity * n.velocity);
  if (g.played) x *= within(*s.zone, g.dynamic.now(), 0.03f);
  if (s.held > 0 && g.heldDecay.now() > 0) x *= dbToGain(-float(std::min(s.held * g.heldDecay.of(n, t), 119.0)));
  if (s.placement >= 0) x *= placements[size_t(s.placement)].shape.at(t);
  auto quarter = [](double x) { return float(std::clamp(x, 0.0, 1.0) * kPi / 2); };
  if (s.tied) x *= std::sin(quarter((t - n.start) / legatoFade.now()));
  if (t > s.cut) x *= s.tiedCut ? std::cos(quarter((t - s.cut) / legatoFade.now())) : float(std::max(0.0, 1 - (t - s.cut) / kCut));
  if (v.strip.cut() && g.mode == ZoneGroup::resample && !v.strip.loops()) x *= float(std::clamp((v.strip.end() - v.at) / (96 * std::max(v.step, 1e-6)), 0.0, 1.0));  // 2 ms
  float pan = std::clamp(g.pan.of(n, t) + s.zone->pan, -1.f, 1.f);
  l = x * std::min(1.f, 1 - pan), r = x * std::min(1.f, 1 + pan);
}

float Sampler::cutoffOf(const Voice& v, double t) const {
  auto &g = *v.start->group;
  auto& n = v.start->note;
  float open = g.filterTouch.of(n, t) * n.velocity + g.filterTracking.of(n, t) * (n.pitch - 60) / 12;
  if (float octaves = g.filterEnv.of(n, t); octaves != 0)
    open += octaves * adsr(t - n.start, n.end - n.start, g.filterAttack.of(n, t), 0, g.filterDecay.of(n, t), g.filterSustain.of(n, t), g.filterRelease.of(n, t));
  return Svf::g(g.cutoff.of(n, t) * std::exp2(open));
}

void Sampler::settle(Voice& v, double t) const {
  auto &s = *v.start;
  gains(v, t, v.l, v.r), v.g = cutoffOf(v, t - kTickSeconds);
  bool out = s.group->mode == ZoneGroup::resample ? v.at >= v.strip.end() + Resampler::kTaps / 2 : v.age > 0 && !v.grains[0].on && !v.grains[1].on;
  double let = t - s.note.end;
  v.done = out || t >= s.cut + (s.tiedCut ? double(legatoFade.now()) : kCut) || (let > 0 && std::exp(-6.9078 * let / s.group->release_.of(s.note, t)) < 1e-5);
}

void Sampler::play(Voice& v, double t, float* L, float* R) const {
  auto &s = *v.start;
  auto& g = *s.group;
  bool fresh = v.fresh;
  if (fresh) gains(v, t, v.l, v.r), v.g = cutoffOf(v, t);
  float l[kTick] {}, r[kTick] {}, l0 = v.l, r0 = v.r, g0 = v.g;
  double at = v.at, step = v.step, age = double(v.age);
  drift(v, t);
  double to = v.step, grow = fresh ? 0 : (to - step) / kTick;
  if (fresh) step = to;
  const float* table = Resampler::tableFor(std::max(step, to));
  if (g.mode == ZoneGroup::resample) {
    for (int i = 0; i < kTick; ++i) {
      step += grow;
      v.strip.read(at, table, l[i], r[i]);
      at += step;
    }
  } else {
    double moved = kTick * step + (kTick + 1) / 2.0 * (to - step);
    for (int k = 0; k < 2; ++k) {
      auto& grain = v.grains[k];
      if (!grain.on) continue;
      int64_t which = v.count - 1 - (((v.count - 1) ^ k) & 1);  // the newest one with this place
      if (which < 0) continue;
      double place = grain.at - moved, pace = step, since = age - double(which * v.grain);
      for (int i = 0; i < kTick; ++i) {
        pace += grow;
        double x = (since + i) / double(2 * v.grain);
        if (x >= 1) break;
        float window = which == 0 && x < 0.5 ? 1.f : float(0.5 - 0.5 * std::cos(2 * kPi * x)), a = 0, b = 0;
        v.strip.read(place, table, a, b);
        l[i] += a * window, r[i] += b * window;
        place += pace;
      }
    }
  }
  settle(v, t + kTickSeconds);
  if (g.filter != ZoneGroup::none) {
    float k = 2 - 2 * g.resonance.of(s.note, t);
    for (int i = 0; i < kTick; ++i) {
      float gi = g0 + (v.g - g0) * (float(i + 1) / kTick);
      for (int stage = 0; stage <= int(g.steep); ++stage)
        for (int side = 0; side < (v.strip.mono() ? 1 : 2); ++side) {
          float& x = side ? r[i] : l[i];
          auto o = v.filter[stage][side].run(x, gi, k);
          x = g.filter == ZoneGroup::low ? o.low : g.filter == ZoneGroup::high ? o.high : g.filter == ZoneGroup::band ? o.band * k : o.low + o.high;
        }
    }
  }
  if (v.strip.mono()) std::copy_n(l, kTick, r);
  for (int i = 0; i < kTick; ++i) {
    float x = float(i + 1) / kTick;
    L[i] += l[i] * (l0 + (v.l - l0) * x), R[i] += r[i] * (r0 + (v.r - r0) * x);
  }
}

}  // namespace offscreen
