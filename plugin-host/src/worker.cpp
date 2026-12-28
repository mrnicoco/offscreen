// A process that plays one layer. It keeps the plugins of the layer loaded between jobs, and if one of them crashes,
// only this process ends.
//
// It is told, in frames (frames.h):
//   {"do": "job", "id", "layer", "job", "paths": [a path for each plugin], "states": [a file or ""], "input": a file or ""}
//   {"do": "render", "id", "from", "to"}      in samples. Goes on from the last one if it fits, without a new start
//   {"do": "window", "index", "open"}
//   {"do": "hand", "index", "seen", "whole", "over", "events"}
//       from somebody who looks at the window elsewhere: the last picture that arrived there, and what they did since (screen.h).
//       `whole` asks for all of it again, and `over` ends it, as 15 seconds without a word do
//   {"do": "live", "line", "offer"}           somebody wants to play the plugins from a page (live.h), or with "over", no longer
// It says:
//   {"type": "loaded", "id"}
//   {"type": "live", "line", "answer"}, or "over" and "why"
//   {"type": "live", "plays": true}           renders have to wait, and those that were asked for are dropped. False: they may go on
//   {"type": "piece", "id", "from", "frames", "end"}    and the sound: 32-bit float stereo, or nothing if it is silent
//   {"type": "changed", "id", "index", "moved": {"<parameter>": value}, "holding"}
//       and the new settings as a .vstpreset file, unless a knob is still held. What it renders from now on has the change
//   {"type": "window", "index", "open"}
//   {"type": "picture", "index", "n", "whole", "panes": [{"id", "x", "y", "wide", "high"}], "parts": [{"id", "x", "y", "wide", "high", "size"}]}
//       what changed in the window, and in its menus and dialogs, whose places are counted from its corner. The pictures of the
//       parts follow each other in the bytes. No more than three are on their way at once
//   {"type": "problem", "id", "message"}
#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <thread>
#include "commands.h"
#include "live.h"
#include "platform.h"
#include "player.h"
#include "remote.h"
#include "sha256.h"
#include "window.h"

namespace offscreen {
namespace {

using Clock = std::chrono::steady_clock;
constexpr int kPiece = kRate / 5;

std::string contentOf(const std::string& path) {
  if (path.empty()) return {};
  std::ifstream in(std::filesystem::path(reinterpret_cast<const char8_t*>(path.c_str())), std::ios::binary);
  if (!in) throw Error("could not read " + path);
  return { std::istreambuf_iterator<char>(in), {} };
}

struct Slot {
  std::unique_ptr<Plugin> plugin;
  std::string path;
  std::string state;                       // the settings that it has now, by the name of their file: their SHA-256
  std::string mark;                        // of the settings, as the plugin tells them
  std::set<Plugin::ParamID> moved;         // away from the state, by a job
  Clock::time_point quietUntil {};         // plugins report changes a little after they were given settings
  std::unique_ptr<Window> window;
  bool closing = false;
  bool left = false;                       // the person went to another window
  std::string seen;                        // the settings at that moment, if the plugin had said nothing of a change
  Clock::time_point seenAt {};
  bool restless = false;                   // its settings differ each time, so they tell nothing
  bool told = false;                       // of a knob that was still held
};

class Worker {
 public:
  int run() {
    takePipes();
    loop_ = makeLoop();
    std::thread reader([this] {
      auto all = [](char* to, size_t count) { while (count) { auto n = pipeRead(to, count); if (!n) return false; to += n, count -= n; } return true; };
      for (char head[8]; all(head, 8);) {
        Message m;
        std::string j(getSize(head), 0);
        m.bytes.resize(getSize(head + 4));
        if (!all(j.data(), j.size()) || !all(m.bytes.data(), m.bytes.size())) break;
        m.json = Json::parse(j);
        if (m.json.value("do", "") == "hand") {   // at once, whatever the plugins do
          try { remote_.hand(m.json); } catch (const Json::exception&) { /* nonsense moves nothing */ }
          continue;
        }
        { std::lock_guard guard(lock_); inbox_.push_back(std::move(m)); }
        loop_->wake();
      }
      std::_Exit(0);                       // the program that started this one has gone, and a plugin may hang on its way out
    });
    std::thread player([this] { play(); });
    reader.detach(), player.detach();
    loop_->run([this] { step(); });
    return 0;
  }

 private:
  static void say(const Json& j, std::string bytes = {}) { pipeWrite(packed({ j, std::move(bytes) })); }

  // Calculates the sound beside the main thread, one piece at a time.
  void play() {
    for (;;) {
      {
        std::unique_lock guard(lock_);
        go_.wait(guard, [&] { return playing_; });
      }
      try {
        if (seek_) player_->seek(from_);
        end_ = player_->render(sound_, int(std::min<int64_t>(kPiece, to_ - from_)));
        trouble_.clear();
      } catch (const std::exception& e) { trouble_ = e.what(); }
      { std::lock_guard guard(lock_); playing_ = false, finished_ = true; }
      loop_->wake();
    }
  }

  // Everything else happens here. A plugin may handle the messages of its window while it is asked something, and that
  // must not start a second step inside the first.
  void step() {
    if (inside_) { again_ = true; return; }
    inside_ = true;
    do { again_ = false; once(); } while (again_);
    inside_ = false;
  }

  void once() {
    {
      std::lock_guard guard(lock_);
      if (playing_) return;                // the plugins are busy, and this is called again after the piece
      if (finished_) finished_ = false, delivered_ = false;
    }
    if (!delivered_) delivered_ = true, deliver();
    noticeChanges();
    live_.look();
    for (;;) {
      Message m;
      {
        std::lock_guard guard(lock_);
        if (inbox_.empty()) break;
        m = std::move(inbox_.front()), inbox_.pop_front();
      }
      try { obey(m.json); }
      catch (const std::exception& e) { say({ { "type", "problem" }, { "id", m.json.value("id", 0) }, { "message", e.what() } }); }
    }
    takeTurns();
    if (player_ && !changing()) next();
  }

  // Whoever plays comes first. Only when nothing has sounded for a while do the plugins calculate a recording, and they
  // go back at the next key, or once there is nothing left to calculate.
  void takeTurns() {
    bool open = live_.open(), plays = open && (live_.wanted() || !live_.rests());
    if (open != hurries_) hurry(hurries_ = open);
    if (plays != told_) {
      told_ = plays;
      if (plays) wishes_.clear();
      say({ { "type", "live" }, { "plays", plays } });
    }
    if (!open) return giveBack();
    for (auto& s : slots_) if (s.plugin && s.plugin->renewed) live_.hold();   // such as after another instrument was loaded into a sampler
    if (!live_.held() || !player_) return;
    if (!live_.wanted() && !plays) {
      if (!wishes_.empty()) return;
      if (Clock::now() - rendered_ < std::chrono::seconds(1)) return;  // the next part may be on its way
    }
    bool afresh = false;
    Live::Setup setup;
    for (auto& s : slots_) {
      afresh = afresh || !s.plugin->live() || s.plugin->renewed;
      if (s.plugin->live()) { if (s.plugin->renewed) s.plugin->restart(); } else s.plugin->live(true);
      setup.chain.push_back(s.plugin.get());
    }
    player_->still(setup);
    live_.release(std::move(setup), afresh);
  }

  void giveBack() {
    for (auto& s : slots_) if (s.plugin && s.plugin->live()) s.plugin->live(false), fresh_ = true;
  }

  void obey(const Json& j) {
    auto what = j.at("do").get<std::string>();
    if (what == "job") return open(j);
    if (what == "render") {
      if (j.at("id") == id_) wishes_.push_back({ j.at("from"), j.at("to") });
      return;
    }
    if (what == "live") {
      auto line = j.at("line").get<std::string>();
      if (j.contains("offer")) live_.answer(line, j["offer"]);
      else live_.hangUp("it was ended", line);
      return;
    }
    if (what == "rested") {                // somebody who looks from elsewhere never goes to another window
      auto index = j.at("index").get<size_t>();
      if (index < slots_.size()) slots_[index].left = true, again_ = true;
      return;
    }
    if (what == "window") {
      auto index = j.at("index").get<size_t>();
      if (index >= slots_.size() || !slots_[index].plugin) throw Error("this plugin is not loaded");
      auto& slot = slots_[index];
      if (!j.at("open").get<bool>()) return close(slot, index);
      if (slot.window) return slot.window->bringForward(), say({ { "type", "window" }, { "index", index }, { "open", true } });
      slot.window = openWindow(*slot.plugin, slot.plugin->name() + " - " + layer_, [this, index] { slots_[index].closing = true; loop_->wake(); },
                               [this, index] { slots_[index].left = true; loop_->wake(); });
      remote_.offer(index, slot.window->screen());
      slot.quietUntil = Clock::now() + std::chrono::milliseconds(500);
      say({ { "type", "window" }, { "index", index }, { "open", true } });
    }
  }

  void close(Slot& slot, size_t index) {
    slot.closing = false;
    if (!slot.window) return;
    remote_.withdraw(index);
    slot.window = nullptr;
    say({ { "type", "window" }, { "index", index }, { "open", false } });
  }

  void open(const Json& j) {
    live_.hold();                          // for a moment, unless there is something to load
    player_ = nullptr, wishes_.clear(), id_ = j.at("id"), layer_ = j.at("layer");
    auto& job = j.at("job");
    auto& chain = job.at("chain");
    auto old = std::move(slots_);
    slots_.clear();
    for (size_t i = 0; i < chain.size(); ++i) {  // keeps the plugins that are already there
      auto uid = chain[i].at("plugin").get<std::string>();
      auto known = std::find_if(old.begin(), old.end(), [&](Slot& s) { return s.plugin && s.plugin->uid() == uid; });
      bool same = known != old.end() && size_t(known - old.begin()) == i;
      if (known != old.end()) slots_.push_back(std::move(*known)), known->plugin = nullptr;
      else slots_.emplace_back();
      if (!same && slots_[i].window) remote_.withdraw(size_t(known - old.begin())), slots_[i].window = nullptr;   // its window would answer for another place in the chain
    }
    for (size_t i = 0; i < old.size(); ++i) if (old[i].window) close(old[i], i);
    old.clear();
    for (size_t i = 0; i < chain.size(); ++i)
      if (!slots_[i].plugin) {
        slots_[i].plugin = std::make_unique<Plugin>(j.at("paths").at(i), chain[i].at("plugin"));
        slots_[i].plugin->stirred = [this] { loop_->wake(); };
        slots_[i].mark = sha256(slots_[i].plugin->state());
      }

    Player::Chain plugins;
    for (auto& s : slots_) plugins.push_back(s.plugin.get());
    std::shared_ptr<const Recording> input;
    if (auto file = j.value("input", ""); !file.empty()) {
      if (file != inputFile_) input_ = std::make_shared<Recording>(readWav(file)), inputFile_ = file;
      input = input_;
    }
    auto player = std::make_unique<Player>(job, plugins, input);

    // The settings must be the ones of the state, except for what this job moves by itself.
    for (size_t i = 0; i < slots_.size(); ++i) {
      auto& s = slots_[i];
      std::set<Plugin::ParamID> moves;
      for (auto& [plugin, id] : player->moves()) if (plugin == int(i)) moves.insert(id);
      auto file = j.at("states").at(i).get<std::string>();
      auto state = std::filesystem::path(file).stem().string();
      if (s.state != state || !std::includes(moves.begin(), moves.end(), s.moved.begin(), s.moved.end())) {
        s.plugin->state(contentOf(file));
        s.state = state, s.mark = sha256(s.plugin->state());
        s.quietUntil = Clock::now() + std::chrono::milliseconds(500);
      }
      s.moved = moves;
      if (chain[i].contains("parameters"))  // the window shows the knobs that stay where the job puts them
        for (auto& [id, points] : chain[i]["parameters"].items()) if (points.size() == 1) s.plugin->show(Plugin::ParamID(std::stoul(id)), points[0].at(1));
    }
    player_ = std::move(player), fresh_ = true;
    say({ { "type", "loaded" }, { "id", id_ } });
  }

  void next() {
    while (!wishes_.empty()) {
      if (live_.open()) {
        if (told_) return wishes_.clear();   // it was asked before the word arrived that somebody plays
        live_.hold();
        if (live_.wanted()) return loop_->wake();
      }
      giveBack();
      auto& w = wishes_.front();
      w.to = std::min(w.to, player_->length());
      if (w.from >= w.to) {
        if (w.from >= player_->length()) say({ { "type", "piece" }, { "id", id_ }, { "from", w.from }, { "frames", 0 }, { "end", true } });
        wishes_.pop_front();
        continue;
      }
      seek_ = fresh_ || player_->position() != w.from;
      fresh_ = false, from_ = w.from, to_ = w.to;
      { std::lock_guard guard(lock_); playing_ = true; }
      go_.notify_one();
      return;
    }
  }

  void deliver() {
    rendered_ = Clock::now();
    if (!player_ || wishes_.empty()) return;
    if (!trouble_.empty()) {
      wishes_.clear(), fresh_ = true;
      return say({ { "type", "problem" }, { "id", id_ }, { "message", trouble_ } });
    }
    auto count = int64_t(sound_.size() / 2);
    bool silent = std::all_of(sound_.begin(), sound_.end(), [](float x) { return x == 0; });
    std::string bytes;
    if (!silent) bytes.assign(reinterpret_cast<const char*>(sound_.data()), sound_.size() * 4);
    // A knob that was turned during this piece is in its sound, but not in the job.
    for (auto& s : slots_) if (s.window && !s.plugin->moved.empty()) return wishes_.clear(), void(fresh_ = true);
    say({ { "type", "piece" }, { "id", id_ }, { "from", from_ }, { "frames", count }, { "end", end_ } }, std::move(bytes));
    wishes_.front().from += count;
    if (end_ || wishes_.front().from >= wishes_.front().to) wishes_.pop_front();
  }

  bool changing() const {
    return std::any_of(slots_.begin(), slots_.end(), [](auto& s) { return s.window && s.plugin && !s.plugin->moved.empty(); });
  }

  // Some plugins don't tell that somebody chose another preset or kit. So their settings are compared when the person leaves
  // the window. Those that differ a second later, although nobody is there, hold something like the time, and don't count.
  void lookAgain(Slot& s, Clock::time_point now) {
    constexpr auto kPause = std::chrono::milliseconds(1100);
    if (std::exchange(s.left, false) && !s.restless && !s.plugin->touched && !s.plugin->holding && s.seen.empty()) {
      if (auto mark = sha256(s.plugin->state()); mark != s.mark) s.seen = mark, s.seenAt = now, loop_->wakeIn(1200);
    }
    if (s.seen.empty() || now - s.seenAt < kPause) return;
    if (sha256(s.plugin->state()) == s.seen) s.plugin->touched = true; else s.restless = true;
    s.seen.clear();
  }

  // A change in a window becomes new settings a moment after the last movement, and every so often while a knob turns.
  void noticeChanges() {
    auto now = Clock::now();
    for (size_t i = 0; i < slots_.size(); ++i) {
      auto& s = slots_[i];
      if (!s.plugin) continue;
      auto& p = *s.plugin;
      if (!s.window) { p.moved.clear(), p.touched = false; continue; }
      lookAgain(s, now);
      bool closing = s.closing;
      if (closing) p.holding = false;
      bool released = s.told && !p.holding;
      if (p.moved.empty() && p.touched && now < s.quietUntil) p.touched = false;
      if (p.touched || closing || released) {
        if (!closing && !released && now - lastChange_ < std::chrono::milliseconds(150)) { loop_->wakeIn(50); continue; }
        p.settle();
        std::string state;
        if (!p.holding) state = p.state();
        auto mark = p.holding ? std::string() : sha256(state);
        bool different = p.holding ? !p.moved.empty() : mark != s.mark || !p.moved.empty() || released;
        auto moved = Json::object();
        for (auto& [id, value] : p.moved) {
          moved[std::to_string(id)] = value;
          if (player_) player_->turn(int(i), id, value);
        }
        p.moved.clear(), p.touched = false;
        if (different) {
          s.mark = mark, s.state = hex(mark), s.told = p.holding, lastChange_ = now, fresh_ = true;
          wishes_.clear();                 // they were for the sound before
          say({ { "type", "changed" }, { "id", id_ }, { "index", i }, { "moved", moved }, { "holding", p.holding } }, std::move(state));
        }
      }
      if (closing) close(s, i);
    }
  }

  struct Wish { int64_t from, to; };
  std::unique_ptr<Loop> loop_;
  std::vector<Slot> slots_;
  std::unique_ptr<Player> player_;
  std::shared_ptr<const Recording> input_;
  std::string inputFile_, layer_;
  std::deque<Wish> wishes_;
  int id_ = 0;
  bool fresh_ = true, inside_ = false, again_ = false, delivered_ = true;
  Clock::time_point lastChange_ {}, rendered_ {};
  bool told_ = false;                      // that somebody plays
  bool hurries_ = false;
  Live live_ { [](const Json& j) { say(j); }, [this] { loop_->wake(); } };
  Remote remote_ { [](Message m) { say(m.json, std::move(m.bytes)); }, [this](size_t index) {
    { std::lock_guard guard(lock_); inbox_.push_back({ { { "do", "rested" }, { "index", index } }, {} }); }
    loop_->wake();
  } };

  std::mutex lock_;                        // for what the threads share
  std::condition_variable go_;
  std::deque<Message> inbox_;
  bool playing_ = false, finished_ = false;
  bool seek_ = false, end_ = false;        // belongs to `play` while `playing_`
  int64_t from_ = 0, to_ = 0;
  std::vector<float> sound_;
  std::string trouble_;
};

}  // namespace

int worker() { return (new Worker)->run(); }  // never taken apart, as some plugins crash when they are unloaded

}  // namespace offscreen
