#include "player.h"
#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>

namespace offscreen {

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {

constexpr int64_t kRunUp = 2 * kRate;
constexpr int64_t kSilence = 2 * kRate;   // as long as this after the last note, and the rest is taken as silent
int64_t frames(double seconds) { return std::llround(seconds * kRate); }

}  // namespace

Recording readWav(const std::string& path) {
  std::ifstream in(std::filesystem::path(reinterpret_cast<const char8_t*>(path.c_str())), std::ios::binary);
  std::string all((std::istreambuf_iterator<char>(in)), {});
  auto fail = [&](const char* why) { return Error("the recording " + std::string(why)); };
  if (all.size() < 12 || all.compare(0, 4, "RIFF") || all.compare(8, 4, "WAVE")) throw fail("is not a WAV file");
  auto u16 = [&](size_t p) { return uint32_t(uint8_t(all[p])) | uint32_t(uint8_t(all[p + 1])) << 8; };
  uint32_t kind = 0, channels = 0, rate = 0, bits = 0;
  for (size_t p = 12; p + 8 <= all.size();) {
    size_t size = getSize(&all[p + 4]), body = p + 8;
    size = std::min(size, all.size() - body);
    if (!all.compare(p, 4, "fmt ") && size >= 16) {
      kind = u16(body), channels = u16(body + 2), rate = getSize(&all[body + 4]), bits = u16(body + 14);
      if (kind == 0xFFFE && size >= 26) kind = u16(body + 24);
    } else if (!all.compare(p, 4, "data")) {
      if (!channels || !rate || !((kind == 1 && (bits == 16 || bits == 24 || bits == 32)) || (kind == 3 && bits == 32))) throw fail("is of a kind that is not known here");
      size_t wide = bits / 8, count = size / (wide * channels);
      auto sample = [&](size_t i, uint32_t c) -> float {
        const char* s = &all[body + (i * channels + std::min(c, channels - 1)) * wide];
        if (kind == 3) { float x; std::memcpy(&x, s, 4); return x; }
        uint32_t x = 0;
        for (size_t b = 0; b < wide; ++b) x |= uint32_t(uint8_t(s[b])) << (8 * (b + 4 - wide));
        return float(int32_t(x) / 2147483648.0);
      };
      Recording r;
      auto length = size_t(double(count) * kRate / rate);
      r.left.resize(length), r.right.resize(length);
      for (size_t i = 0; i < length; ++i) {
        double at = double(i) * rate / kRate;
        auto a = size_t(at);
        auto part = float(at - double(a));
        for (uint32_t c = 0; c < 2; ++c) (c ? r.right : r.left)[i] = sample(a, c) * (1 - part) + (part > 0 && a + 1 < count ? sample(a + 1, c) * part : 0);
      }
      return r;
    }
    p = body + size + (size & 1);
  }
  throw fail("holds no sound");
}

Player::Player(const Json& job, Chain chain, std::shared_ptr<const Recording> input) : chain_(std::move(chain)), input_(std::move(input)) {
  length_ = frames(job.at("seconds")), ends_ = frames(job.value("ends", 0.0));
  channel_ = std::clamp(job.value("channel", 1), 1, 16) - 1;
  for (auto* p : chain_) delays_.push_back(delay_), delay_ += p->latency();

  for (auto& t : job.at("tempo")) {
    double beat = t.at(0), bpm = t.at(1);
    tempo_.push_back({ beat, tempo_.empty() ? 0 : tempo_.back().seconds + (beat - tempo_.back().beat) * 60 / tempo_.back().bpm, bpm });
  }
  if (tempo_.empty()) tempo_.push_back({ 0, 0, 120 });

  auto* first = chain_.empty() ? nullptr : chain_[0];
  bool pedal = first && first->controller(64, channel_).has_value();
  for (auto& n : job.at("notes")) {
    auto start = frames(n.at(0)), end = std::max(start + 1, frames(double(n.at(0)) + double(n.at(pedal ? 1 : 2))));
    events_.push_back({ start, 1, notes_.size() }), events_.push_back({ end, 0, notes_.size() });
    notes_.push_back({ start, end, n.at(3), n.at(4) });
  }
  std::stable_sort(events_.begin(), events_.end(), [](auto& a, auto& b) { return a.at != b.at ? a.at < b.at : a.order < b.order; });

  auto curve = [&](int plugin, ParamID id, bool steps, const Json& points) {
    Curve c { plugin, id, steps, {} };
    for (auto& p : points) c.points.push_back({ p.at(0), p.at(1) });
    if (!c.points.empty()) moves_.insert({ plugin, id }), curves_.push_back(std::move(c));
  };
  if (first && first->hearsNotes() && job.contains("controls"))
    for (auto& [name, points] : job["controls"].items()) {
      int number = name == "bend" ? int(kPitchBend) : name == "pressure" ? int(kAfterTouch) : std::atoi(name.c_str() + 2);
      if (auto id = first->controller(number, channel_)) curve(0, *id, true, points);
    }
  auto& plugins = job.at("chain");
  for (size_t i = 0; i < plugins.size(); ++i)
    if (plugins[i].contains("parameters"))
      for (auto& [id, points] : plugins[i]["parameters"].items()) curve(int(i), ParamID(std::stoul(id)), false, points);
}

double Player::valueAt(const Curve& c, double seconds) {
  auto after = std::upper_bound(c.points.begin(), c.points.end(), seconds, [](double t, auto& p) { return t < p.first; });
  if (after == c.points.begin()) return c.points[0].second;
  auto& a = *(after - 1);
  if (after == c.points.end() || c.steps) return a.second;
  return a.second + (after->second - a.second) * (seconds - a.first) / (after->first - a.first);
}

void Player::turn(int plugin, ParamID id, double value) {
  for (auto& c : curves_) if (c.plugin == plugin && c.id == id && c.points.size() == 1) c.points[0].second = value;
}

void Player::still(Live::Setup& to) const {
  to.channel = channel_, to.bpm = tempo_[0].bpm;
  for (auto& c : curves_) if (!c.steps) to.knobs.push_back({ c.plugin, c.id, c.points[0].second });
}

void Player::seek(int64_t to) {
  int64_t start = std::max<int64_t>(0, to - kRunUp) / kBlock * kBlock;
  for (auto* p : chain_) p->restart();
  ready_.clear(), silent_ = 0;
  for (auto& c : curves_) c.last = -1;
  nextEvent_ = events_.size();                 // no notes while the plugins glide to their first settings
  for (int i = 0; i < 8; ++i) block(start, false);
  nextEvent_ = size_t(std::lower_bound(events_.begin(), events_.end(), start, [](auto& e, int64_t t) { return e.at < t; }) - events_.begin());
  clock_ = start;
  if (chain_.size() && chain_[0]->hearsNotes())
    for (size_t i = 0; i < notes_.size(); ++i)  // already held
      if (notes_[i].start < start && notes_[i].end > start) {
        Vst::Event e {};
        e.type = Vst::Event::kNoteOnEvent;
        auto key = std::clamp(int(std::lround(notes_[i].pitch)), 0, 127);
        e.noteOn = { int16(channel_), int16(key), (notes_[i].pitch - float(key)) * 100, notes_[i].velocity, 0, int32(i) };
        chain_[0]->events.addEvent(e);
      }
  int64_t drop = to - start + delay_;
  position_ = to;
  while (drop > 0) {
    block(clock_, true), clock_ += kBlock;
    int64_t keep = std::max<int64_t>(0, kBlock - drop);
    for (int64_t i = kBlock - keep; i < kBlock; ++i) ready_.push_back(left_[i]), ready_.push_back(right_[i]);
    drop -= kBlock;
  }
}

void Player::block(int64_t at, bool playing) {
  // The recording that goes in, or silence.
  for (int i = 0; i < kBlock; ++i) {
    bool inside = playing && input_ && at + i < int64_t(input_->left.size());
    left_[i] = inside ? input_->left[size_t(at + i)] : 0, right_[i] = inside ? input_->right[size_t(at + i)] : 0;
  }
  if (!chain_.empty() && chain_[0]->hearsNotes())
    for (; nextEvent_ < events_.size() && events_[nextEvent_].at < at + kBlock; ++nextEvent_) {
      auto& next = events_[nextEvent_];
      auto& note = notes_[next.note];
      Vst::Event e {};
      e.sampleOffset = int32(next.at - at);
      auto key = std::clamp(int(std::lround(note.pitch)), 0, 127);
      auto cents = (note.pitch - float(key)) * 100;
      if (next.order) e.type = Vst::Event::kNoteOnEvent, e.noteOn = { int16(channel_), int16(key), cents, note.velocity, int32(std::min<int64_t>(note.end - note.start, INT32_MAX)), int32(next.note) };
      else e.type = Vst::Event::kNoteOffEvent, e.noteOff = { int16(channel_), int16(key), 0, int32(next.note), cents };
      chain_[0]->events.addEvent(e);
    }

  for (auto& c : curves_) {
    int64_t from = at - delays_[size_t(c.plugin)];
    auto& plugin = *chain_[size_t(c.plugin)];
    if (!playing) {
      double v = valueAt(c, double(at) / kRate);
      if (v != c.last) plugin.change(c.id, 0, c.last = v);
      continue;
    }
    double end = double(from + kBlock - 1) / kRate;
    auto p = std::lower_bound(c.points.begin(), c.points.end(), double(from) / kRate, [](auto& point, double t) { return point.first < t; });
    int offset = 0;
    for (; p != c.points.end() && p->first <= end; ++p) {
      int here = std::clamp(int(std::llround(p->first * kRate) - from), 0, kBlock - 1);
      if (p->second != c.last) {
        if (c.steps && here > offset) plugin.change(c.id, here - 1, c.last);  // or the plugin would draw a slope
        plugin.change(c.id, here, p->second);
      }
      c.last = p->second, offset = here;
    }
    if (!c.steps && end > 0)
      if (double v = valueAt(c, end); v != c.last) plugin.change(c.id, kBlock - 1, v), c.last = v;
  }

  for (size_t i = 0; i < chain_.size(); ++i) {
    int64_t here = std::max<int64_t>(0, at - delays_[i]);
    double seconds = double(here) / kRate;
    auto t = std::upper_bound(tempo_.begin() + 1, tempo_.end(), seconds, [](double s, auto& x) { return s < x.seconds; }) - 1;
    ProcessContext context {};
    context.sampleRate = kRate, context.projectTimeSamples = context.continousTimeSamples = here;
    context.tempo = t->bpm, context.projectTimeMusic = t->beat + (seconds - t->seconds) * t->bpm / 60;
    context.timeSigNumerator = context.timeSigDenominator = 4, context.barPositionMusic = std::floor(context.projectTimeMusic / 4) * 4;
    context.state = ProcessContext::kTempoValid | ProcessContext::kTimeSigValid | ProcessContext::kProjectTimeMusicValid | ProcessContext::kBarPositionValid | ProcessContext::kContTimeValid;
    if (playing) context.state |= ProcessContext::kPlaying;
    chain_[i]->process(left_, right_, context);
  }
}

bool Player::render(std::vector<float>& out, int samples) {
  out.clear();
  samples = int(std::min<int64_t>(samples, length_ - position_));
  while (int(ready_.size() / 2) < samples) {
    block(clock_, true), clock_ += kBlock;
    for (int i = 0; i < kBlock; ++i) ready_.push_back(left_[i]), ready_.push_back(right_[i]);
  }
  out.assign(ready_.begin(), ready_.begin() + 2 * std::max(0, samples));
  ready_.erase(ready_.begin(), ready_.begin() + std::ptrdiff_t(out.size()));
  bool quiet = std::all_of(out.begin(), out.end(), [](float x) { return std::abs(x) < 1e-5f; });
  silent_ = quiet && position_ >= ends_ ? silent_ + samples : 0;
  position_ += samples;
  return position_ >= length_ || silent_ >= kSilence;
}

}  // namespace offscreen
