#include "workers.h"
#include <algorithm>
#if defined(__SSE2__) || defined(_M_X64)
#include <immintrin.h>
#endif

namespace offscreen {

Workers::Workers(int threads) {
  if (threads <= 0) threads = int(std::max(1u, std::thread::hardware_concurrency()));
  for (int i = 1; i < threads; ++i)
    threads_.emplace_back([this] {
      FastSmallNumbers fast;
      for (uint32_t seen = 0;;) {
        round_.wait(seen);
        seen = round_.load();
        if (stop_) return;
        help();
        busy_.fetch_sub(1);
      }
    });
}

Workers::~Workers() {
  stop_ = true;
  round_.fetch_add(1), round_.notify_all();
  for (auto& t : threads_) t.join();
}

void Workers::help() { for (int i; (i = next_.fetch_add(1)) < count_;) (*job_)(i); }

void Workers::each(int count, const std::function<void(int)>& job) {
  if (threads_.empty() || count < 2) { for (int i = 0; i < count; ++i) job(i); return; }
  job_ = &job, count_ = count, busy_ = int(threads_.size()), next_ = 0;
  round_.fetch_add(1), round_.notify_all();
  help();
  for (int tries = 0; busy_.load() > 0;) pause(tries);  // every helper has left before the next round starts
}

void Workers::pause(int& tries) {
#if defined(__SSE2__) || defined(_M_X64)
  if (++tries < 200) { _mm_pause(); return; }
#endif
  std::this_thread::yield();
}

#if defined(__SSE2__) || defined(_M_X64)
FastSmallNumbers::FastSmallNumbers() : old_(_mm_getcsr()) { _mm_setcsr(old_ | 0x8040); }
FastSmallNumbers::~FastSmallNumbers() { _mm_setcsr(old_); }
#else
FastSmallNumbers::FastSmallNumbers() { (void) old_; }
FastSmallNumbers::~FastSmallNumbers() = default;
#endif

}  // namespace offscreen
