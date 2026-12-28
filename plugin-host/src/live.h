// Plays the plugins of a layer at once, for somebody at a keyboard on another computer. A page opens a direct line to this
// process (WebRTC). Its keys arrive there, and the sound leaves in blocks of 2.7 ms. PROTOCOL.md describes the packets.
#pragma once
#include <array>
#include <atomic>
#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include "plugin.h"

namespace offscreen {

// Everything but `run` belongs to the main thread. While `held`, the plugins are free for something else.
class Live {
 public:
  struct Knob { int plugin; Plugin::ParamID id; double value; };
  struct Setup { std::vector<Plugin*> chain; int channel = 0; double bpm = 120; std::vector<Knob> knobs; };

  // `say` gets news for the page, and `wake` is called from any thread when `look` has something to do.
  Live(std::function<void(const Json&)> say, std::function<void()> wake);
  ~Live();

  void answer(const std::string& line, const std::string& offer);  // the last page to ask is the one that plays
  void hangUp(const std::string& why, const std::string& line = {});  // the present line, or only this one
  void look();                             // often, for a line that opened, ended or fell silent

  bool open() const { return open_; }      // somebody is there
  bool held() const { return held_; }
  bool wanted() const { return wanted_; }  // a key was struck while the plugins do something else
  bool rests() const { return rests_; }    // nothing sounded for a while, so that the plugins may do something else

  void hold();                             // returns once the plugins are free
  void release(Setup setup, bool afresh);  // plays on. `afresh`: the plugins were restarted, and forgot everything

 private:
  struct Line;
  using Bytes = std::vector<std::byte>;
  void heard(const Bytes& data);
  void run();
  void block();
  void take(uint8_t status, uint8_t a, uint8_t b);
  void lift(int key);
  void quiet();                            // lets go of everything

  std::function<void(const Json&)> say_;
  std::function<void()> wake_;
  std::shared_ptr<Line> line_;             // `lock_` guards the pointer
  std::atomic<bool> open_ { false }, wanted_ { false }, rests_ { false }, stays_ { false };

  std::mutex lock_;
  std::condition_variable news_;
  bool held_ = true, inside_ = false, stop_ = false, hush_ = false;
  std::vector<std::array<uint8_t, 3>> keys_;  // not yet played
  uint32_t nextKey_ = 0;                   // the number of the event that comes next
  bool begun_ = false;

  // What only the thread of the sound uses, or the main thread while it is held.
  Setup setup_;
  std::array<std::optional<Plugin::ParamID>, 130> controls_;
  std::map<std::pair<int, Plugin::ParamID>, double> set_;  // the knobs as they were last sent
  struct Held { int id = -1; bool down = false; };
  std::array<Held, 128> notes_;
  bool pedal_ = false;                     // of a plugin that knows none
  int nextNote_ = 0;
  uint32_t number_ = 0;                    // of the next packet
  int64_t time_ = 0, silent_ = 0;
  std::thread thread_;
};

}  // namespace offscreen
