// Shows the window of a plugin to somebody who is not at this computer, and moves the mouse for them.
#pragma once
#include <chrono>
#include <condition_variable>
#include <functional>
#include <map>
#include <mutex>
#include <thread>
#include "screen.h"

namespace offscreen {

// It works beside the main thread, so that a plugin that thinks for a while doesn't lose what the hand does.
class Remote {
 public:
  // `say` gets the pictures (see "picture" in worker.cpp). `rested` is called when the hand has been still for a moment.
  Remote(std::function<void(Message)> say, std::function<void(size_t)> rested);
  ~Remote();
  void offer(size_t index, std::shared_ptr<Screen> screen);  // a window is open
  void withdraw(size_t index);
  void hand(const Json& j);                // from the person (see "hand" in worker.cpp). From any thread

 private:
  using Clock = std::chrono::steady_clock;
  struct Shown { int wide = 0, high = 0; std::vector<uint32_t> pixels; std::vector<char> missing; };  // what the person sees now
  void run();
  void look(size_t index, bool whole);

  std::function<void(Message)> say_;
  std::function<void(size_t)> rested_;
  std::map<int64_t, Shown> shown_;         // belongs to the thread, like these
  std::vector<Area> places_;
  int64_t sent_ = 0;                       // the number of the last picture

  std::mutex lock_;
  std::condition_variable news_;
  std::map<size_t, std::shared_ptr<Screen>> screens_;
  std::vector<Json> events_;
  size_t index_ = 0;                       // the window that is looked at
  int64_t seen_ = 0;                       // the last picture that arrived there
  bool watched_ = false, whole_ = false, stop_ = false;
  Clock::time_point heard_ {}, moved_ {};
  std::thread thread_;
};

}  // namespace offscreen
