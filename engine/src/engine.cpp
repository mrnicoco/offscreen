// Calculates the sound of a project, node by node.
#include "engine.h"
#include "builder.h"

namespace offscreen {

double Node::tail() const {
  double t = 0.05;
  for (auto& i : inserts) t += i->tail();
  return t;
}

void Node::skip(int64_t ticks) {
  int64_t from = -delayIn - start;
  if (source) source->skip(from, ticks);
  for (auto& i : inserts) i->skip(from, ticks), from -= i->latency() / kTick;
  level.skip(from, ticks), pan.skip(from, ticks);
  for (auto* s : inputs) if (!s->route) s->level.skip(-s->from->delayOut - s->from->start, ticks);
}

void Node::run(int64_t now, int ticks, std::vector<std::vector<float>>* parts) {
  if (parts) for (auto& p : *parts) p.resize(p.size() + size_t(2 * kTick * ticks));
  for (int j = 0; j < ticks; ++j, ++now) {
    const int offset = j * kTick;
    float l[kTick] {}, r[kTick] {};
    bool sound = false;
    for (size_t input = 0; input < inputs.size(); ++input) {
      auto* s = inputs[input];
      const Node& from = *s->from;
      if (!s->route) s->level.tick(double(now - from.delayOut - from.start) * kTickSeconds);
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
      for (int i = 0; i < kTick; ++i) l[i] += a[0][i], r[i] += a[1][i];
      if (parts) {
        float* out = (*parts)[input].data() + (*parts)[input].size() - size_t(2 * kTick * (ticks - j));
        for (int i = 0; i < kTick; ++i) out[2 * i] = a[0][i], out[2 * i + 1] = a[1][i];
      }
      sound = true;
    }

    int64_t local = now - delayIn - start;
    if (source) sound |= source->run(double(local) * kTickSeconds, l, r);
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
      for (int i = 0; i < kTick; ++i) {
        float g = level.at(i), p = pan.at(i);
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

Engine::Engine(const Json& project, const std::string& folder, double startSeconds, Workers* workers) : workers_(workers) {
  build(*this, project, folder);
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
  if (now_ > 0) {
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
  auto job = [&](int i) {
    Node& n = *nodes_[size_t(i)];
    for (auto* o : n.needs) for (int tries = 0; o->done.load(std::memory_order_acquire) != block;) Workers::pause(tries);
    n.run(now, ticks, &n == master_ ? captured_ : nullptr);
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

float Engine::peak(const std::string& path) const {
  float p = -1;
  for (auto& n : nodes_) if (n->path == path) p = std::max(p, n->loudest);
  if (p < 0) throw Error("there is no track at " + path);
  return p;
}

std::vector<std::string> Engine::stems() const {
  std::vector<std::string> out;
  for (auto* s : master_->inputs) out.push_back(s->from->path);
  return out;
}

Studio::Studio(const Json& project, std::string folder, int threads)
    : project_(project), folder_(std::move(folder)), workers_(threads), current_(std::make_unique<Engine>(project_, folder_, 0, &workers_)) {}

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
}
void Studio::replace(const Json& project) {
  auto next = std::make_unique<Engine>(project, folder_, current_->position(), &workers_);
  project_ = project;
  change(std::move(next));
}
void Studio::seek(double seconds) { change(std::make_unique<Engine>(project_, folder_, seconds, &workers_)); }
void Studio::change(std::unique_ptr<Engine> next) { leaving_ = std::move(current_), current_ = std::move(next), faded_ = 0; }

}  // namespace offscreen
