#include "remote.h"
#include <algorithm>
#include <cstring>

namespace offscreen {

namespace {
using namespace std::chrono_literals;
constexpr auto kStep = 60ms, kCalmStep = 250ms;    // between two pictures, and when the hand was still for longer than kCalm
constexpr auto kAnswer = 25ms;                     // from an event to a picture of what it did
constexpr auto kCalm = 20s;
constexpr auto kAway = 15s;                        // without a word, the person is gone
constexpr auto kLetGo = 3s;                        // and what they hold is let go before that
constexpr auto kRest = 1500ms;
constexpr int64_t kOnTheWay = 3;                   // pictures that have not arrived yet
constexpr int kTile = 64;
constexpr size_t kMost = 400'000;                  // bytes in one message. The rest follows in the next
}  // namespace

Remote::Remote(std::function<void(Message)> say, std::function<void(size_t)> rested) : say_(std::move(say)), rested_(std::move(rested)), thread_([this] { run(); }) {}
Remote::~Remote() { { std::lock_guard guard(lock_); stop_ = true; } news_.notify_all(), thread_.join(); }

void Remote::offer(size_t index, std::shared_ptr<Screen> screen) { std::lock_guard guard(lock_); screens_[index] = std::move(screen); }
void Remote::withdraw(size_t index) { std::lock_guard guard(lock_); screens_.erase(index); }

void Remote::hand(const Json& j) {
  {
    std::lock_guard guard(lock_);
    auto index = j.at("index").get<size_t>();
    if (j.value("over", false)) { if (index == index_) watched_ = false; }
    else {
      if (!watched_ || index != index_) whole_ = true, events_.clear();
      watched_ = true, index_ = index, heard_ = Clock::now();
      whole_ = whole_ || j.value("whole", false);
      seen_ = std::max(seen_, j.value("seen", int64_t(0)));
      for (auto& e : j.value("events", Json::array())) events_.push_back(e);
    }
  }
  news_.notify_all();
}

void Remote::run() {
  std::shared_ptr<Screen> now;
  size_t index = 0;
  bool restless = false, held = false;
  auto next = Clock::now();
  std::unique_lock guard(lock_);
  for (;;) {
    if (watched_) news_.wait_until(guard, next, [&] { return stop_ || !events_.empty() || !watched_; });
    else if (!now) news_.wait(guard, [&] { return stop_ || watched_; });
    if (stop_) return;
    auto time = Clock::now();
    if (watched_ && time - heard_ > kAway) watched_ = false;
    auto it = screens_.find(index_);
    auto wanted = watched_ && it != screens_.end() ? it->second : nullptr;
    auto events = std::exchange(events_, {});
    if (!wanted) events.clear();
    bool changed = wanted != now, letGo = held && time - heard_ > kLetGo, rested = false;
    if (!events.empty()) moved_ = time, restless = true, next = std::min(next, time + kAnswer);
    else if (restless && time - moved_ > kRest) restless = false, rested = true;
    bool draws = wanted && time >= next;
    if (draws || !wanted) next = time + (time - moved_ > kCalm ? kCalmStep : kStep);
    if (changed) whole_ = true;
    bool whole = whole_;
    if (whole) seen_ = sent_;                      // whatever was on its way no longer counts
    draws = draws && sent_ - seen_ < kOnTheWay;
    if (draws) whole_ = false;
    guard.unlock();

    try {
      if (changed) {
        if (now) now->release(), now->end();
        now = wanted, index = index_, held = false;
        if (now) now->begin();
      }
      if (now) {
        for (auto& e : events) now->act(e), held = true;
        if (letGo) now->release(), held = false;
        if (draws) look(index, whole);
      }
    } catch (const std::exception&) { /* the window is on its way out, or an event was nonsense */ }
    if (rested && now) rested_(index);
    guard.lock();
  }
}

void Remote::look(size_t index, bool whole) {
  std::shared_ptr<Screen> screen;
  { std::lock_guard guard(lock_); if (auto it = screens_.find(index); it != screens_.end()) screen = it->second; }
  auto panes = screen ? screen->look() : std::vector<Pane>();
  if (panes.empty()) { if (whole) { std::lock_guard guard(lock_); whole_ = true; } return; }
  if (whole) shown_.clear();
  auto parts = Json::array(), all = Json::array();
  std::string bytes;
  std::vector<Area> places;
  std::map<int64_t, Shown> shown;
  for (auto& p : panes) {
    auto [x, y, wide, high] = p.at;
    all.push_back({ { "id", p.id }, { "x", x }, { "y", y }, { "wide", wide }, { "high", high } }), places.push_back(p.at);
    auto& s = shown[p.id] = std::move(shown_[p.id]);
    int across = (wide + kTile - 1) / kTile, down = (high + kTile - 1) / kTile;
    if (s.wide != wide || s.high != high) s = { wide, high, std::vector<uint32_t>(p.pixels.size()), std::vector<char>(size_t(across * down), 1) };
    std::vector<char> differs(size_t(across * down));
    for (int ty = 0; ty < down; ++ty)
      for (int tx = 0; tx < across; ++tx) {
        auto& d = differs[size_t(ty * across + tx)] = s.missing[size_t(ty * across + tx)];
        size_t count = size_t(std::min(kTile, wide - tx * kTile)) * 4;
        for (int row = ty * kTile; !d && row < std::min(high, (ty + 1) * kTile); ++row) {
          auto at = size_t(row) * size_t(wide) + size_t(tx * kTile);
          d = std::memcmp(&p.pixels[at], &s.pixels[at], count) != 0;
        }
      }
    // Neighbours go together, up to four rows of tiles high.
    for (int ty = 0; ty < down; ++ty)
      for (int tx = 0; tx < across; ++tx) {
        auto is = [&](int c, int r) -> char& { return differs[size_t(r * across + c)]; };
        if (!is(tx, ty) || bytes.size() > kMost) continue;
        int right = tx, below = ty + 1;
        while (right < across && is(right, ty)) ++right;
        auto fits = [&] { for (int c = tx; c < right; ++c) if (!is(c, below)) return false; return true; };
        while (below < std::min(down, ty + 4) && fits()) ++below;
        Area part { tx * kTile, ty * kTile, std::min(wide, right * kTile) - tx * kTile, std::min(high, below * kTile) - ty * kTile };
        auto picture = screen->picture(p, part);
        parts.push_back({ { "id", p.id }, { "x", part.x }, { "y", part.y }, { "wide", part.wide }, { "high", part.high }, { "size", picture.size() } });
        bytes += picture;
        for (int r = ty; r < below; ++r) for (int c = tx; c < right; ++c) is(c, r) = 0, s.missing[size_t(r * across + c)] = 0;
        for (int row = part.y; row < part.y + part.high; ++row) {
          auto at = size_t(row) * size_t(wide) + size_t(part.x);
          std::memcpy(&s.pixels[at], &p.pixels[at], size_t(part.wide) * 4);
        }
      }
  }
  auto same = [](const Area& a, const Area& b) { return a.x == b.x && a.y == b.y && a.wide == b.wide && a.high == b.high; };
  bool moved = !std::equal(places.begin(), places.end(), places_.begin(), places_.end(), same) || shown.size() != shown_.size();
  shown_ = std::move(shown), places_ = std::move(places);
  if (parts.empty() && !moved && !whole) return;
  { std::lock_guard guard(lock_); ++sent_; }
  say_({ { { "type", "picture" }, { "index", index }, { "n", sent_ }, { "whole", whole }, { "panes", all }, { "parts", parts } }, std::move(bytes) });
}

}  // namespace offscreen
