// Gets a newer version of this program, and has it installed while nothing plays.
#pragma once
#include <condition_variable>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include "frames.h"

namespace offscreen {

extern const char* const kVersion;               // "2026-12-28 f2128a5", or "own build", which never updates itself
bool isNewer(const std::string& theirs, const std::string& ours);

class Updater {
 public:
  // `calm` says for how many seconds nothing has played, `changed` is called when state() has something new, and
  // `problem` gets a line for the person who asked for the update.
  Updater(std::string folder, bool alone, std::function<double()> calm, std::function<void()> changed, std::function<void(const std::string&)> problem);
  ~Updater();
  static bool can();                              // whether this copy came from the installer
  void now();                                     // somebody asked, so it does not wait for long
  void alone(bool yes);                           // whether it updates without being asked
  // {"state": "none" | "loading" | "ready" | "installing" | "failed", "version"}, or null if it can't
  Json state();

 private:
  void run();
  void check(bool asked);
  void set(const std::string& state, const std::string& version);
  std::string folder_, state_ = "none", version_;
  bool alone_, asked_ = false, stop_ = false;
  std::function<double()> calm_;
  std::function<void()> changed_;
  std::function<void(const std::string&)> problem_;
  std::mutex lock_;
  std::condition_variable news_;
  std::thread thread_;
};

// Other processes and files, in update_win.cpp. `program` is the file that runs now.
bool startUpdate(const std::string& folder, const std::string& version);
int finishUpdate(const std::string& version, const std::string& program);

}  // namespace offscreen
