// Calculates the sound of a project, node by node.
#include "engine.h"
#include "builder.h"
#include "plugin.h"

namespace offscreen {

double Node::tail() const {
  double t = 0.05;
  for (auto& i : inserts) t += i->tail();
  return t;
}

void Node::skip(int64_t ticks) {
  auto move = [&](auto& x, int64_t from) {  // a clip can start before the project, and then its first part is skipped too
    int64_t first = std::min<int64_t>(from, 0);
    x.skip(first, from + ticks - first);
  };
  int64_t from = -delayIn - start;
  if (source) move(*source, from);
  for (auto& i : inserts) move(*i, from), from -= i->latency() / kTick;
  move(level, from), move(pan, from);
  for (auto* n : placed) move(n->place, -delayIn - n->start);
  for (auto* s : inputs) if (!s->route) move(s->level, -s->from->delayOut - s->from->start);
}

void Node::goBack(int64_t now, int64_t ticks) {
  shift += ticks;
  for (auto* l : listeners) l->start += ticks;
  auto again = [](auto& s) { s.restart(); };
  if (source) source->restart();
  for (auto& i : inserts) Setting::restartAll(*i);
  again(level), again(pan);
  for (auto* n : placed) Setting::restartAll(n->place);
  for (auto* s : inputs) if (!s->route) again(s->level);
  skip(now - shift);
  if (!source) return;
  // The source runs a little before it is heard, because its filters start empty.
  constexpr int kBefore = 64;
  int64_t local = now - shift - delayIn - start;
  source->restart();
  source->skip(std::min<int64_t>(0, local - kBefore), local - kBefore - std::min<int64_t>(0, local - kBefore));
  float peak = 0;
  for (int i = kBefore; i > 0; --i) {
    float l[kTick] {}, r[kTick] {};
    source->run(double(local - i) * kTickSeconds, l, r);
    peak = 0;
    for (int k = 0; k < kTick; ++k) peak = std::max({ peak, std::abs(l[k]), std::abs(r[k]) });
  }
  rising = peak > 1e-4f ? 0.f : 1.f;
}

void Node::run(int64_t now, int ticks, std::vector<std::vector<float>>* parts, const Loop& loop) {
  if (parts) for (auto& p : *parts) p.resize(p.size() + size_t(2 * kTick * ticks));
  for (int j = 0; j < ticks; ++j, ++now) {
    const int offset = j * kTick;
    while (turns < loop.turns.size() && now >= loop.turns[turns].now + delayIn) goBack(now, loop.turns[turns].back), ++turns;
    float l[kTick] {}, r[kTick] {};
    bool sound = false;
    for (auto* n : placed) n->place.tick(double(now - delayIn - n->start - shift) * kTickSeconds);
    for (size_t input = 0; input < inputs.size(); ++input) {
      auto* s = inputs[input];
      const Node& from = *s->from;
      if (!s->route) s->level.tick(double(now - from.delayOut - from.start - shift) * kTickSeconds);
      const auto& given = s->beforeFader ? from.before : from.out;
      bool live = from.awake[size_t(j)] && !from.muted;
      if (!live && s->active == 0) continue;
      float a[2][kTick];
      for (int ch = 0; ch < 2; ++ch)
        for (int i = 0; i < kTick; ++i) a[ch][i] = live ? given[ch][offset + i] * (s->route ? 1.f : s->level.at(i)) : 0;
      if (!s->held.empty()) {
        auto& slot = s->held[s->slot];
        s->slot = (s->slot + 1) % s->held.size();
        for (int ch = 0; ch < 2; ++ch) for (int i = 0; i < kTick; ++i) std::swap(a[ch][i], slot[size_t(ch * kTick + i)]);
        s->active = live ? int(s->held.size()) : s->active - 1;
      }
      if (headphones) headphones->add(input, s->around, a[0], a[1]);
      else for (int i = 0; i < kTick; ++i) l[i] += a[0][i], r[i] += a[1][i];
      if (parts) {
        float* out = (*parts)[input].data() + (*parts)[input].size() - size_t(2 * kTick * (ticks - j));
        for (int i = 0; i < kTick; ++i) out[2 * i] = a[0][i], out[2 * i + 1] = a[1][i];
      }
      sound = true;
    }
    if (headphones) sound |= headphones->take(l, r);

    int64_t local = now - delayIn - start - shift;
    if (source) {
      constexpr int kFade = 15;   // ticks, so 5 ms
      int64_t left = loop.to > loop.from ? loop.to - (local + start) : kFade + 1;
      if (left <= 0) left = kFade + 1;  // it plays after the loop
      if (rising < 1 || left <= kFade) {
        float a[kTick] {}, b[kTick] {};
        sound |= source->run(double(local) * kTickSeconds, a, b);
        auto falling = [&](int64_t ticksLeft) { return std::min(1.f, float(ticksLeft) / kFade); };
        float from = rising * falling(left), to = std::min(1.f, rising + 1.f / kFade) * falling(left - 1);
        for (int i = 0; i < kTick; ++i) { float g = from + (to - from) * (float(i + 1) / kTick); l[i] += a[i] * g, r[i] += b[i] * g; }
        rising = std::min(1.f, rising + 1.f / kFade);
      } else sound |= source->run(double(local) * kTickSeconds, l, r);
    }
    quiet = sound ? 0 : quiet + kTickSeconds;
    bool wasAwake = awake[size_t(j ? j - 1 : lastTick)];
    bool isAwake = awake[size_t(j)] = sound || quiet < tail();
    if (wasAwake && !isAwake) for (auto& i : inserts) i->clear();
    for (auto& i : inserts) {
      double t = double(local) * kTickSeconds;
      i->tick(t);
      if (isAwake) i->process(t, l, r);
      local -= i->latency() / kTick;
    }

    level.tick(double(local) * kTickSeconds), pan.tick(double(local) * kTickSeconds);
    float peak = 0;
    if (isAwake) {
      double t = double(local) * kTickSeconds;
      float from = shape.at(t), to = shape.at(t + kTickSeconds);
      for (int i = 0; i < kTick; ++i) {
        float g = level.at(i) * (from + (to - from) * (float(i + 1) / kTick)), p = pan.at(i);
        before[0][offset + i] = l[i], before[1][offset + i] = r[i];
        out[0][offset + i] = l[i] * g * std::min(1.f, 1 - p), out[1][offset + i] = r[i] * g * std::min(1.f, 1 + p);
        peak = std::max({ peak, std::abs(out[0][offset + i]), std::abs(out[1][offset + i]) });
      }
    }
    loudest = muted ? 0 : std::max(peak, loudest * 0.9917f);  // falls by about 20 dB in 0.1 s
    loud.at(now) = loudest;
  }
  lastTick = ticks - 1;
}

Engine::Engine(const Json& project, const std::string& folder, double startSeconds, Workers* workers, const std::string& alone, bool headphones) : workers_(workers) {
  build(*this, project, folder, alone, headphones);
  goTo(std::max(0.0, startSeconds));
}
Engine::~Engine() = default;

// Settings, oscillators and recordings jump to a moment directly. Sound is only calculated for the last part before it,
// long enough for echoes and reverbs to fill again.
void Engine::goTo(double seconds) {
  FastSmallNumbers fast;
  std::map<const Node*, double> tails;
  double longest = 0;
  for (auto& n : nodes_) {
    double t = 0;
    for (auto* o : n->needs) t = std::max(t, tails[o]);
    longest = std::max(longest, tails[n.get()] = t + n->tail());
  }
  auto goal = int64_t(seconds / kTickSeconds);
  now_ = std::max<int64_t>(0, goal - int64_t((longest + 0.5) / kTickSeconds));
  if (now_ > 0 || std::any_of(nodes_.begin(), nodes_.end(), [](auto& n) { return n->start < 0; })) {
    auto skip = [&](int i) { nodes_[size_t(i)]->skip(now_); };
    if (workers_) workers_->each(int(nodes_.size()), skip);
    else for (int i = 0; i < int(nodes_.size()); ++i) skip(i);
  }
  for (int64_t end = goal + master_->delayOut; now_ < end;) calculate(int(std::min<int64_t>(kBlock, end - now_)));
  ready_ = taken_ = 0;
  position_ = goal * kTick;
  auto extra = size_t(std::llround(seconds * kRate) - position_);
  std::vector<float> unused(extra * 2);
  render(unused.data(), unused.data() + extra, extra);
}

void Engine::calculate(int ticks) {
  int64_t block = ++block_, now = now_;
  if (loop_.to > loop_.from) {
    int64_t back = 0;
    for (auto& t : loop_.turns) back += t.back;
    for (int64_t next; (next = loop_.to + back) < now + ticks && next >= now;) loop_.turns.push_back({ next, loop_.to - loop_.from }), back += loop_.to - loop_.from;
  }
  auto job = [&](int i) {
    Node& n = *nodes_[size_t(i)];
    for (auto* o : n.needs) for (int tries = 0; o->done.load(std::memory_order_acquire) != block;) Workers::pause(tries);
    n.run(now, ticks, &n == master_ ? captured_ : nullptr, loop_);
    n.done.store(block, std::memory_order_release);
  };
  if (workers_ && nodes_.size() > 8) workers_->each(int(nodes_.size()), job);
  else for (int i = 0; i < int(nodes_.size()); ++i) job(i);
  for (int j = 0; j < ticks; ++j)
    if (!master_->awake[size_t(j)]) for (auto& c : master_->out) std::fill_n(c + j * kTick, kTick, 0.f);
  now_ += ticks, ready_ = ticks * kTick, taken_ = 0;
}

void Engine::render(float* left, float* right, size_t frames) {
  FastSmallNumbers fast;
  for (size_t done = 0; done < frames;) {
    if (taken_ == ready_) calculate(kBlock);
    size_t n = std::min(size_t(ready_ - taken_), frames - done);
    std::copy_n(master_->out[0] + taken_, n, left + done), std::copy_n(master_->out[1] + taken_, n, right + done);
    taken_ += int(n), done += n, position_ += int64_t(n);
  }
}

double Engine::position() const {
  int64_t p = position_;
  for (auto& t : loop_.turns) if (t.now * kTick <= position_) p -= t.back * kTick;
  return double(p) / kRate;
}

void Engine::loop(double from, double to) {
  loop_.from = std::llround(from / kTickSeconds), loop_.to = std::llround(to / kTickSeconds);
  if (loop_.from == 0 && loop_.to == 0) return;
  if (from < 0 || loop_.to - loop_.from < 150) throw Error("a loop lasts at least 0.05 seconds");
}

void Engine::set(const std::string& path, float value) {
  auto it = settings_.find(path);
  if (it == settings_.end()) throw Error("there is no setting at " + path);
  for (auto* s : it->second) s->set(std::clamp(value, s->spec().low, s->spec().high));
}

std::vector<SettingInfo> Engine::settings() const {
  std::vector<SettingInfo> out;
  for (auto& [path, all] : settings_) out.push_back({ path, all[0]->base(), all[0]->spec() });
  return out;
}

std::map<std::string, float> Engine::peaks() const {
  std::map<std::string, float> out;
  for (auto& n : nodes_) out[n->path] = std::max(out[n->path], n->loudest);
  return out;
}

std::map<std::string, float> Engine::reductions() const {
  std::map<std::string, float> out;
  for (auto& n : nodes_)
    for (auto& i : n->inserts) if (float db = i->reduction(); db < -0.05f) out[n->path + "/" + i->id] = std::min(out[n->path + "/" + i->id], db);
  return out;
}

float Engine::peak(const std::string& path) const {
  auto all = peaks();
  auto it = all.find(path);
  if (it == all.end()) throw Error("there is no track at " + path);
  return it->second;
}

std::vector<std::string> Engine::stems() const {
  std::vector<std::string> out;
  for (auto* s : master_->inputs) out.push_back(s->from->path);
  return out;
}

std::vector<Melody> Engine::melodies() const {
  std::map<const Node*, const Node*> parents;
  for (auto& s : sends_) if (s->route) parents[s->from] = s->to;
  std::map<int, const Node*> ordered;
  for (auto& n : nodes_) ordered[n->order] = n.get();
  std::vector<Melody> out;
  std::map<std::string, size_t> known;  // the clips of a layer go to the same melody
  for (auto& [order, node] : ordered) {
    auto* score = dynamic_cast<const Score*>(node->source.get());
    bool muted = false;
    auto* last = node;
    for (auto* n = node; n; n = parents.count(n) ? parents[n] : nullptr) muted |= n->muted, last = n;
    if (!score || score->notes.empty() || muted || last != master_) continue;
    auto [place, isNew] = known.emplace(node->path, out.size());
    if (isNew) out.push_back({ node->path, node->name, score->channel, score->program, {}, {}, dynamic_cast<const Drums*>(score) != nullptr });
    auto& m = out[place->second];
    double start = double(node->start) * kTickSeconds;
    for (auto n : score->notes) {
      if (n.placement >= 0) n.velocity *= score->placements[size_t(n.placement)].shape.gain;
      n.start += start, m.notes.push_back(n);
    }
    for (auto& c : score->controls) {
      auto to = std::find_if(m.controls.begin(), m.controls.end(), [&](auto& x) { return x.id == c.id; });
      if (to == m.controls.end()) to = m.controls.insert(to, { c.id, {} });
      else if (c.points[0].first > 0) to->points.push_back({ start, c.id == "cc11" ? 1.f : c.id == "bend" || c.id == "cc64" ? 0.f : c.points[0].second });
      for (auto& [time, value] : c.points) to->points.push_back({ start + time, value });
    }
  }
  for (auto& m : out) {
    std::stable_sort(m.notes.begin(), m.notes.end(), [](auto& a, auto& b) { return a.start < b.start; });
    for (auto& c : m.controls) std::stable_sort(c.points.begin(), c.points.end(), [](auto& a, auto& b) { return a.first < b.first; });
  }
  return out;
}

std::vector<Bake> Engine::bakes() const {
  std::map<std::string, Bake> out;
  auto add = [&](const Source* s) {
    auto* p = dynamic_cast<const Plugin*>(s);
    const char* names[] { "ready", "old", "missing" };
    if (p) out.insert({ p->path + " " + p->key, { p->path, p->key, names[int(p->state)], p->job } });
  };
  for (auto& n : nodes_) {
    add(n->source.get());
    if (auto* hits = dynamic_cast<const Hits*>(n->source.get())) for (auto& v : hits->voices) add(v->source.get());
  }
  std::vector<Bake> list;
  for (auto& [name, bake] : out) list.push_back(std::move(bake));
  return list;
}

Studio::Studio(const Json& project, std::string folder, int threads, std::string alone, double seconds, bool headphones)
    : project_(project), folder_(std::move(folder)), alone_(std::move(alone)), headphones_(headphones), workers_(threads), current_(std::make_unique<Engine>(project_, folder_, seconds, &workers_, alone_, headphones_)) {}

void Studio::render(float* left, float* right, size_t frames) {
  constexpr size_t kFade = kRate / 100;
  current_->render(left, right, frames);
  if (!leaving_) return;
  std::vector<float> l(std::min(frames, kFade - faded_)), r(l.size());
  leaving_->render(l.data(), r.data(), l.size());
  for (size_t i = 0; i < l.size(); ++i) {
    float g = float(++faded_) / kFade;
    left[i] = l[i] + (left[i] - l[i]) * g, right[i] = r[i] + (right[i] - r[i]) * g;
  }
  if (faded_ == kFade) leaving_.reset();
}

void Studio::set(const std::string& path, float value) {
  current_->set(path, value);
  auto& place = settingAt(project_, path);
  (place.is_object() ? place["value"] : place) = value;
  for (auto& b : current_->bakes()) if (path.rfind(b.path + "/", 0) == 0) return replace(Json(project_));  // it needs another bake
}
void Studio::replace(const Json& project, bool headphones) {
  auto next = std::make_unique<Engine>(project, folder_, current_->position(), &workers_, alone_, headphones);
  project_ = project, headphones_ = headphones;
  change(std::move(next));
}
void Studio::seek(double seconds) { change(std::make_unique<Engine>(project_, folder_, seconds, &workers_, alone_, headphones_)); }
void Studio::change(std::unique_ptr<Engine> next) { leaving_ = std::move(current_), current_ = std::move(next), faded_ = 0, current_->loop(loopFrom_, loopTo_); }
void Studio::loop(double from, double to) { current_->loop(from, to), loopFrom_ = from, loopTo_ = to; }

}  // namespace offscreen
