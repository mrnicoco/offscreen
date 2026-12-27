// A few threads that share a list of jobs. The caller helps, and returns when all jobs are done.
#pragma once
#include <atomic>
#include <functional>
#include <thread>
#include <vector>

namespace offscreen {

class Workers {
 public:
  explicit Workers(int threads = 0);  // in total, with the caller. 0 takes all cores
  ~Workers();
  Workers(const Workers&) = delete;
  // Jobs start in order. A job may wait for an earlier one with `pause`. Only one caller at a time.
  void each(int count, const std::function<void(int)>& job);
  static void pause(int& tries);
  int threads() const { return int(threads_.size()) + 1; }

 private:
  void help();
  std::vector<std::thread> threads_;
  const std::function<void(int)>* job_ = nullptr;
  int count_ = 0;
  std::atomic<uint32_t> round_ { 0 };
  std::atomic<int> next_ { 1 << 30 }, busy_ { 0 };
  std::atomic<bool> stop_ { false };
};

// Very quiet tails would otherwise slow the processor down.
class FastSmallNumbers {
 public:
  FastSmallNumbers();
  ~FastSmallNumbers();
 private:
  unsigned old_ = 0;
};

}  // namespace offscreen
