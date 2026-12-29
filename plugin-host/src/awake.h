// Keeps this PC from going to sleep by itself, as far as the person chose it. The screen may still turn off, and the
// person can still send the PC to sleep.
#pragma once
#include <chrono>
#include <functional>
#include <mutex>
#include <string>
#include "platform.h"

namespace offscreen {

struct AwakeWish {
  static constexpr int kNever = 0, kAlways = -1;
  static constexpr int kChoices[] { kNever, 10, 120, 480, kAlways };
  int minutes = kNever;                           // after the last use
  bool onBattery = false;
};

// Empty if the PC should stay awake, or why it may sleep.
std::string whySleep(const AwakeWish& wish, const Power& power, std::chrono::seconds unused, std::chrono::seconds unreached);

class Awake {
 public:
  using Clock = std::chrono::steady_clock;
  // `changed` gets a line for the person, and whether the PC is kept awake. From any thread
  Awake(std::string folder, std::function<void(const std::string&, bool)> changed);
  ~Awake();
  AwakeWish wish();
  void wish(const AwakeWish& w);                  // kept in awake.json, because settings.json is held during a login
  void used();                                    // somebody needs this PC now
  void reached();                                 // the server answered
  void woke();                                    // the person woke the PC. Windows forgets the request when they send it to sleep
  void check();                                   // call it often

 private:
  void decide(bool again = false);

  std::string file_;
  std::function<void(const std::string&, bool)> changed_;
  std::mutex lock_;
  AwakeWish wish_;
  Clock::time_point used_ = Clock::now(), reached_ = used_, checked_ {};
  bool keeps_ = false;
  std::string said_;
};

}  // namespace offscreen
