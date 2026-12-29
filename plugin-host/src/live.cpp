#include "live.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <rtc/rtc.hpp>
#include "platform.h"
#if defined(__x86_64__) || defined(_M_X64)
#include <immintrin.h>
#endif

namespace offscreen {

using namespace Steinberg;
using namespace Steinberg::Vst;
using Clock = std::chrono::steady_clock;

namespace {

constexpr size_t kHeader = 8;
constexpr size_t kCrowded = 32 << 10;             // bytes that wait for the network. More would only be late
constexpr int64_t kRest = 3 * kRate;              // of silence, before the plugins may do something else
constexpr auto kOpening = std::chrono::seconds(60), kGone = std::chrono::seconds(10);  // the browser may ask the person first
constexpr auto kLook = std::chrono::milliseconds(500);
constexpr auto kSilentPage = std::chrono::seconds(2);
constexpr float kNothing = 1e-5f;
enum : uint8_t { kKeys = 1, kPing = 2 };                       // from the page
enum : uint8_t { kSound = 1, kSilence = 2, kResting = 3, kPong = 4 };  // to the page

Clock::rep now() { return Clock::now().time_since_epoch().count(); }
Clock::duration since(Clock::rep t) { return Clock::now().time_since_epoch() - Clock::duration(t); }
template <class T> void put(std::byte* to, T x) { std::memcpy(to, &x, sizeof x); }
template <class T> T get(const std::byte* from) { T x; std::memcpy(&x, from, sizeof x); return x; }

}  // namespace

struct Live::Line {
  std::string name;
  std::shared_ptr<rtc::PeerConnection> peer;
  std::shared_ptr<rtc::DataChannel> channel;      // set once, before `ready`
  std::atomic<bool> ready { false }, over { false }, answered { false };
  std::atomic<Clock::rep> word { now() };         // when the page last said something
  std::atomic<uint32_t> late { 0 };               // blocks that did not leave in time
  std::atomic<int> delay { 0 };                   // of the plugins, in samples

  void send(const std::byte* data, size_t size) {
    if (!ready || over) return;
    try { if (channel->bufferedAmount() < kCrowded) channel->send(data, size); }
    catch (const std::exception&) { over = true; }
  }
  void close() {                                  // not from a callback of its own
    over = true;
    if (channel) channel->resetCallbacks(), channel->close();
    peer->resetCallbacks(), peer->close();
  }
};

Live::Live(std::function<void(const Json&)> say, std::function<void()> wake) : say_(std::move(say)), wake_(std::move(wake)) {
  thread_ = std::thread([this] { run(); });
}
Live::~Live() {
  hangUp("");
  { std::lock_guard guard(lock_); stop_ = true; }
  news_.notify_all(), thread_.join();
}

void Live::answer(const std::string& name, const std::string& offer) {
  hangUp("somebody else plays it now");
  auto line = std::make_shared<Line>();
  line->name = name;
  rtc::Configuration c;                           // no server helps to find the way, so it works inside one network
  line->peer = std::make_shared<rtc::PeerConnection>(c);
  std::weak_ptr<Line> weak = line;
  line->peer->onGatheringStateChange([this, weak](rtc::PeerConnection::GatheringState s) {
    auto l = weak.lock();
    if (!l || s != rtc::PeerConnection::GatheringState::Complete || l->answered.exchange(true)) return;
    if (auto d = l->peer->localDescription()) say_({ { "type", "live" }, { "line", l->name }, { "answer", std::string(*d) } });
  });
  line->peer->onStateChange([this, weak](rtc::PeerConnection::State s) {
    using S = rtc::PeerConnection::State;
    if (auto l = weak.lock(); l && (s == S::Failed || s == S::Closed)) l->over = true, wake_();
  });
  line->peer->onDataChannel([this, weak](std::shared_ptr<rtc::DataChannel> channel) {
    auto l = weak.lock();
    if (!l || l->channel) return;
    l->channel = channel;
    channel->onMessage([this, weak](rtc::binary data) { if (auto l = weak.lock()) l->word = now(), heard(data); }, [](std::string) {});
    channel->onClosed([this, weak] { if (auto l = weak.lock()) l->over = true, wake_(); });
    auto ready = [this, weak] { if (auto l = weak.lock()) l->ready = true, wake_(); };
    channel->onOpen(ready);
    if (channel->isOpen()) ready();
  });
  { std::lock_guard guard(lock_); line_ = line, keys_.clear(), begun_ = stays_ = false; }
  try { line->peer->setRemoteDescription(rtc::Description(offer, rtc::Description::Type::Offer)); }
  catch (const std::exception& e) { hangUp(std::string("the direct line did not open: ") + e.what()); }
}

void Live::hangUp(const std::string& why, const std::string& only) {
  std::shared_ptr<Line> line;
  {
    std::lock_guard guard(lock_);
    if (!line_ || (!only.empty() && line_->name != only)) return;
    line = std::move(line_), line_ = nullptr;
  }
  line->close();
  if (!why.empty()) say_({ { "type", "live" }, { "line", line->name }, { "over", true }, { "why", why } });
  hold();
  open_ = wanted_ = rests_ = false;
}

void Live::look() {
  std::shared_ptr<Line> line;
  { std::lock_guard guard(lock_); line = line_; }
  if (!line) return;
  auto silence = since(line->word);
  if (line->over) return hangUp("the direct line ended");
  if (!line->ready) {
    if (silence > kOpening) hangUp("no direct line could be opened. Both computers have to be in the same network");
    return;
  }
  if (silence > kGone) return hangUp("the page fell silent");
  if (silence > kSilentPage) { std::lock_guard guard(lock_); hush_ = true; }
  open_ = true;
}

void Live::hold() {
  std::unique_lock guard(lock_);
  held_ = true;
  news_.wait(guard, [&] { return !inside_; });
  if (std::any_of(keys_.begin(), keys_.end(), [](auto& k) { return k[0] >> 4 == 9 && k[2]; })) wanted_ = true;  // struck this very moment
}

void Live::release(Setup setup, bool afresh) {
  if (!open_) return;
  auto* first = setup.chain.empty() ? nullptr : setup.chain[0];
  bool other = afresh || setup_.chain != setup.chain || setup_.channel != setup.channel;
  setup_ = std::move(setup);
  int delay = 0;
  for (auto* p : setup_.chain) delay += p->latency();
  bool resting = rests_ && !wanted_;
  if (!resting) silent_ = 0;
  if (other) {
    set_.clear(), notes_.fill({}), pedal_ = false;
    for (int i = 0; i < int(controls_.size()); ++i) controls_[size_t(i)] = first && first->hearsNotes() ? first->controller(i, setup_.channel) : std::nullopt;
  }
  for (auto& k : setup_.knobs) {
    auto [at, isNew] = set_.try_emplace({ k.plugin, k.id }, k.value);
    if (!isNew && at->second == k.value) continue;
    at->second = k.value, setup_.chain[size_t(k.plugin)]->change(k.id, 0, k.value);
  }
  {
    std::lock_guard guard(lock_);
    if (line_) line_->delay = delay;
    held_ = false, wanted_ = false, rests_ = resting;
  }
  news_.notify_all();
}

// Each packet repeats the events before it, so that a lost one is made up by the next.
void Live::heard(const Bytes& data) {
  if (data.size() < kHeader) return;
  auto kind = uint8_t(data[0]);
  if (kind == kPing && data.size() >= kHeader + 8) {
    stays_ = uint8_t(data[1]) & 1;
    std::array<std::byte, kHeader + 16> pong {};
    std::shared_ptr<Line> line;
    { std::lock_guard guard(lock_); line = line_; }
    if (!line) return;
    pong[0] = std::byte(kPong), std::memcpy(&pong[kHeader], &data[kHeader], 8);
    put(&pong[kHeader + 8], uint32_t(line->delay)), put(&pong[kHeader + 12], uint32_t(line->late));
    return line->send(pong.data(), pong.size());
  }
  if (kind != kKeys) return;
  auto count = size_t(data[1]);
  auto from = get<uint32_t>(&data[4]);
  if (data.size() < kHeader + 4 * count) return;
  bool struck = false;
  {
    std::lock_guard guard(lock_);
    if (!begun_) begun_ = true, nextKey_ = from;
    if (int32_t(from - nextKey_) > 0) hush_ = true, nextKey_ = from;  // some are lost for good, and one may have been a release
    for (size_t i = 0; i < count; ++i) {
      if (from + uint32_t(i) != nextKey_) continue;
      auto* e = &data[kHeader + 4 * i];
      keys_.push_back({ uint8_t(e[0]), uint8_t(e[1]), uint8_t(e[2]) }), ++nextKey_;
      struck = struck || (uint8_t(e[0]) >> 4 == 9 && uint8_t(e[2]));
    }
    if (!struck) return;
    if (!held_) return void(rests_ = false);
    wanted_ = true;
  }
  wake_();
}

void Live::run() {
#if defined(__x86_64__) || defined(_M_X64)
  _mm_setcsr(_mm_getcsr() | 0x8040);              // numbers next to nothing would take far longer to calculate
#endif
  auto pace = makePace();
  constexpr auto kLong = std::chrono::nanoseconds(int64_t(kLiveBlock) * 1'000'000'000 / kRate);
  auto start = Clock::now();
  int64_t blocks = 0;
  for (;;) {
    {
      std::unique_lock guard(lock_);
      bool waited = held_;
      while (!news_.wait_for(guard, kLook, [&] { return !held_ || stop_; })) if (line_) wake_();
      if (stop_) return;
      if (waited) start = Clock::now(), blocks = 0;
      inside_ = true;
    }
    block();
    std::shared_ptr<Line> line;
    { std::lock_guard guard(lock_); inside_ = false, line = line_; }
    news_.notify_all();
    if (++blocks % 190 == 0) wake_();              // for `look`
    auto due = start + std::chrono::nanoseconds(blocks * kLiveBlock * 1'000'000'000 / kRate);
    auto behind = Clock::now() - due;
    if (behind > kLong && line) ++line->late;
    if (behind > 8 * kLong) start = Clock::now(), blocks = 0;  // what is that late would only make the rest late
    else pace->until(due);
  }
}

void Live::lift(int key) {
  auto& n = notes_[size_t(key)];
  if (n.id < 0) return;
  Vst::Event e {};
  e.type = Vst::Event::kNoteOffEvent, e.noteOff = { int16(setup_.channel), int16(key), 0, n.id, 0 };
  setup_.chain[0]->events.addEvent(e);
  n = {};
}

void Live::quiet() {
  for (int k = 0; k < 128; ++k) lift(k);
  pedal_ = false;
  auto set = [&](int number, double value) { if (auto id = controls_[size_t(number)]) setup_.chain[0]->change(*id, 0, value); };
  set(64, 0), set(kPitchBend, 0.5);
}

void Live::take(uint8_t status, uint8_t a, uint8_t b) {
  auto& first = *setup_.chain[0];
  a &= 127, b &= 127;
  auto control = [&](int number, double value) { if (auto id = controls_[size_t(number)]) first.change(*id, 0, value); };
  switch (status >> 4) {
    case 9: if (b) {
      lift(a);
      Vst::Event e {};
      e.type = Vst::Event::kNoteOnEvent, e.noteOn = { int16(setup_.channel), int16(a), 0, float(b) / 127, 0, nextNote_ };
      first.events.addEvent(e);
      notes_[a] = { nextNote_, true }, nextNote_ = (nextNote_ + 1) & 0xFFFFFF;
      return;
    }
    [[fallthrough]];
    case 8: notes_[a].down = false; if (!pedal_) lift(a); return;
    case 10: if (notes_[a].id >= 0) {
      Vst::Event e {};
      e.type = Vst::Event::kPolyPressureEvent, e.polyPressure = { int16(setup_.channel), int16(a), float(b) / 127, notes_[a].id };
      first.events.addEvent(e);
    } return;
    case 11:
      if (a >= 120) return quiet();
      if (a == 64 && !controls_[64]) {
        pedal_ = b >= 64;
        if (!pedal_) for (int k = 0; k < 128; ++k) if (!notes_[size_t(k)].down) lift(k);
        return;
      }
      return control(a, b / 127.0);
    case 13: return control(kAfterTouch, a / 127.0);
    case 14: {                                    // its middle is at rest
      int x = (a | b << 7) - 8192;
      return control(kPitchBend, 0.5 + x / (x < 0 ? 16384.0 : 16382.0));
    }
    default: return;
  }
}

void Live::block() {
  std::vector<std::array<uint8_t, 3>> keys;
  std::shared_ptr<Line> line;
  bool hush;
  { std::lock_guard guard(lock_); keys.swap(keys_), hush = std::exchange(hush_, false), line = line_; }
  bool plays = !setup_.chain.empty() && setup_.chain[0]->hearsNotes();
  if (plays && hush) quiet();
  if (plays) for (auto& [status, a, b] : keys) take(status, a, b);

  float left[kLiveBlock] {}, right[kLiveBlock] {};
  ProcessContext context {};
  context.sampleRate = kRate, context.projectTimeSamples = context.continousTimeSamples = time_;
  context.tempo = setup_.bpm, context.projectTimeMusic = double(time_) / kRate * setup_.bpm / 60;
  context.timeSigNumerator = context.timeSigDenominator = 4, context.barPositionMusic = std::floor(context.projectTimeMusic / 4) * 4;
  context.state = ProcessContext::kPlaying | ProcessContext::kTempoValid | ProcessContext::kTimeSigValid | ProcessContext::kProjectTimeMusicValid | ProcessContext::kBarPositionValid | ProcessContext::kContTimeValid;
  for (auto* p : setup_.chain) p->takeTurned(), p->process(left, right, context, kLiveBlock);
  time_ += kLiveBlock;

  bool silent = true, down = false;
  for (int i = 0; i < kLiveBlock; ++i) silent = silent && std::abs(left[i]) < kNothing && std::abs(right[i]) < kNothing;
  for (auto& n : notes_) down = down || n.down;
  silent_ = silent && !down && !stays_ && keys.empty() ? silent_ + kLiveBlock : 0;
  bool rests = silent_ >= kRest;
  if (rests != rests_.exchange(rests)) wake_();

  if (!line) return;
  std::byte packet[kHeader + 8 * kLiveBlock];
  packet[0] = std::byte(rests ? kResting : silent ? kSilence : kSound), packet[1] = packet[2] = packet[3] = std::byte(0);
  put(packet + 4, number_++);
  if (rests && silent_ >= kRest + 8 * kLiveBlock && number_ % 64) return;  // the page needs to know at once, and then now and then
  if (!silent) for (size_t i = 0; i < kLiveBlock; ++i) put(packet + kHeader + 8 * i, left[i]), put(packet + kHeader + 8 * i + 4, right[i]);
  line->send(packet, silent ? kHeader : sizeof packet);
}

}  // namespace offscreen
