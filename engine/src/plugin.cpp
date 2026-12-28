#include "plugin.h"
#include <map>
#include <mutex>
#include "files.h"

namespace offscreen {
namespace {

double rounded(double x, double steps) { return std::round(x * steps) / steps; }
double moment(double seconds) { return rounded(seconds, 1e6); }

// The same text always gives the same 32 letters, on every computer.
std::string digest(const std::string& text) {
  std::string out;
  for (uint64_t h : { 0xcbf29ce484222325ull, 0x9ae16a3b2f90404full }) {
    for (unsigned char c : text) h = (h ^ c) * 0x100000001b3ull, h ^= h >> 32;
    char hex[17];
    std::snprintf(hex, sizeof hex, "%016llx", static_cast<unsigned long long>(h));
    out += hex;
  }
  return out;
}

// The movement of a parameter as straight lines, close enough that nobody hears the difference.
Json line(Setting& s, double seconds) {
  constexpr int kStep = 16;            // ticks, so about 5 ms
  constexpr double kClose = 2e-4;
  struct P { double t, v; } from {}, last {};
  double low = -1e18, high = 1e18;     // the slopes that stay close to all points since `from`
  Json out = Json::array();
  auto add = [&](P p) { out.push_back({ moment(p.t), rounded(p.v, 1e5) }); };
  s.restart();
  auto ticks = int64_t(std::ceil(seconds / kTickSeconds));
  for (int64_t i = 0; i <= ticks; ++i) {
    double t = double(i) * kTickSeconds;
    s.tick(t);
    if (i % kStep) continue;
    P p { t, s.now() };
    if (i == 0) { add(from = last = p); continue; }
    double slope = (p.v - from.v) / (p.t - from.t);
    if (slope < low || slope > high) add(from = last), low = -1e18, high = 1e18;
    low = std::max(low, (p.v - kClose - from.v) / (p.t - from.t)), high = std::min(high, (p.v + kClose - from.v) / (p.t - from.t));
    last = p;
  }
  if (last.t > from.t && last.v != from.v) add(last);
  s.restart();
  return out;
}

Json movement(Setting& s, const std::string& written, const std::vector<double>& notes, double seconds) {
  if (s.fixed()) return Json::array({ Json::array({ 0, rounded(s.base(), 1e5) }) });
  static std::mutex lock;                 // most edits leave most movements as they were
  static std::map<std::string, Json> known;
  auto name = digest(written + Json(notes).dump() + std::to_string(seconds));
  {
    std::lock_guard guard(lock);
    if (auto it = known.find(name); it != known.end()) return it->second;
  }
  auto out = line(s, seconds);
  std::lock_guard guard(lock);
  if (known.size() > 500) known.clear();
  return known[name] = out;
}

}  // namespace

void Preview::put(int64_t from, const float* stereo, size_t frames) {
  for (size_t k = 0; k < frames; ++k) {
    int64_t i = from + int64_t(k);
    if (i < 0) continue;
    auto& page = pages_[i / kPage];
    auto at = size_t(i % kPage);
    page.sound[2 * at] = stereo ? stereo[2 * k] : 0, page.sound[2 * at + 1] = stereo ? stereo[2 * k + 1] : 0, page.known[at] = true;
  }
}

void Preview::add(int64_t from, float gainFrom, float gainTo, float* l, float* r) const {
  for (int k = 0; k < kTick; ++k) {
    auto page = pages_.find((from + k) / kPage);
    if (page == pages_.end()) continue;
    auto at = size_t((from + k) % kPage);
    float g = gainFrom + (gainTo - gainFrom) * (float(k + 1) / kTick);
    l[k] += page->second.sound[2 * at] * g, r[k] += page->second.sound[2 * at + 1] * g;
  }
}

std::shared_ptr<Preview> previewAt(const std::string& name) {
  static std::mutex lock;
  static std::map<std::string, std::shared_ptr<Preview>> all;
  std::lock_guard guard(lock);
  auto& p = all[name];
  if (!p) p = std::make_shared<Preview>();
  return p;
}

bool Plugin::run(double t, float* l, float* r) {
  if (t < 0) return false;
  constexpr int kFade = 15;  // ticks, so 5 ms
  auto from = std::llround(t * kRate);
  // Fades out before the last known piece ends.
  float goal = preview_->covers(from, from + kTick * (kFade + 1)) ? 1 : 0;
  if (shown_ < 0) shown_ = goal;
  float before = shown_;
  shown_ = std::clamp(goal, shown_ - 1.f / kFade, shown_ + 1.f / kFade);
  if (before == 0 && shown_ == 0) return state != State::missing && player_.run(t, l, r);
  float a[kTick] {}, b[kTick] {};
  if (state != State::missing) player_.run(t, a, b);  // it goes on, so that it is in the right place afterwards
  for (int i = 0; i < kTick; ++i) {
    float g = 1 - (before + (shown_ - before) * (float(i + 1) / kTick));
    l[i] += a[i] * g, r[i] += b[i] * g;
  }
  preview_->add(from, before, shown_, l, r);
  return true;
}

void Plugin::prepare(const std::string& folder, const Tempo& tempo, double start) {
  double end = recording ? double(recording->length()) / recording->rate : 0;
  for (auto& n : notes) end = std::max(end, n.start + n.length);
  double seconds = end > 0 ? moment(end + tail) : 0;

  job = { { "offscreen_job", 1 }, { "seconds", seconds }, { "ends", moment(end) }, { "take", turn } };
  double first = tempo.beats(start);
  job["tempo"] = Json::array();         // [beat, bpm]
  for (auto& p : tempo.points()) {
    if (p.beat <= first) job["tempo"] = Json::array({ Json::array({ 0, p.bpm }) });
    else if (p.time < start + seconds) job["tempo"].push_back({ moment(p.beat - first), p.bpm });
  }
  if (!input.empty()) job["input"] = input;
  job["chain"] = Json::array();
  for (auto& c : chain) {
    if (c.bypassed) continue;
    Json j { { "plugin", c.uid } };
    if (!c.state.empty()) j["state"] = c.state;
    for (size_t i = 0; i < c.parameters.size(); ++i)
      j["parameters"][c.parameters[i].first] = movement(*c.parameters[i].second, c.written[i], noteStarts, seconds);
    job["chain"].push_back(j);
  }
  job["notes"] = Json::array();         // [start, length, length with the pedal, pitch, velocity]
  for (auto& n : notes) job["notes"].push_back({ moment(n.start), moment(n.written), moment(n.length), rounded(n.pitch, 1e4), rounded(std::clamp(n.velocity, 0.f, 1.f), 1e4) });
  for (auto& c : controls) {            // from 0 to 1, with the pitch wheel at rest at 0.5
    auto& points = job["controls"][c.id] = Json::array();
    for (auto& [time, value] : c.points)
      if (time < seconds) points.push_back({ moment(time), rounded(c.id == "bend" ? std::clamp(0.5 + value / bendRange / 2, 0.0, 1.0) : value, 1e5) });
  }
  job["channel"] = std::max(1, channel);

  key = digest(job.dump());
  auto file = [&](const std::string& k) { return folder + "/baked/" + k + ".wav"; };
  state = State::ready;
  if (seconds == 0 || job["chain"].empty()) { player_.recording = recording; if (!recording) player_.recording = std::make_shared<Recording>(); }
  else if (hasFile(file(key))) player_.recording = recordingAt(file(key));
  else {
    state = State::missing;
    try {
      if (auto index = readFile(folder + "/baked/index.json")) {
        auto last = Json::parse(*index).value(path, "");
        if (!last.empty() && hasFile(file(last))) player_.recording = recordingAt(file(last)), state = State::old;
      }
    } catch (const std::exception&) {}  // it is only a help while the new one is on its way
  }
  preview_ = previewAt(folder + "/" + path);
  player_.visit([](const char*, Setting& s, Spec spec) { s.start(spec, spec.initial); });
}

}  // namespace offscreen
