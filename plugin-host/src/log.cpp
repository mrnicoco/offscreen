#include "log.h"
#include <chrono>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <mutex>

namespace offscreen {

namespace fs = std::filesystem;
namespace {

constexpr uintmax_t kFull = 1 << 20;             // then it becomes log.old.txt, and a new one begins
std::mutex lock;
fs::path file;
std::ofstream out;
std::function<void(const std::string&)> watcher;

std::string now(const char* form) {
  auto t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
  std::tm parts {};
#ifdef _WIN32
  localtime_s(&parts, &t);
#else
  localtime_r(&t, &parts);
#endif
  char s[32];
  return { s, std::strftime(s, sizeof s, form, &parts) };
}

}  // namespace

void startLog(const std::string& folder, std::function<void(const std::string&)> seen) {
  std::lock_guard guard(lock);
  file = fs::path(reinterpret_cast<const char8_t*>(folder.c_str())) / "log.txt";
  out.close(), out.clear(), out.open(file, std::ios::binary | std::ios::app);
  watcher = std::move(seen);
}

std::string logFile() {
  std::lock_guard guard(lock);
  auto s = file.u8string();
  return { s.begin(), s.end() };
}

void log(const std::string& line) {
  std::lock_guard guard(lock);
  if (!out.is_open()) return;
  std::error_code e;
  if (auto size = fs::file_size(file, e); !e && size > kFull) {
    out.close();
    fs::rename(file, fs::path(file).replace_filename("log.old.txt"), e);
    out.open(file, std::ios::binary | std::ios::app);
  }
  out << now("%Y-%m-%d %H:%M:%S ") << line << "\r\n" << std::flush;
  if (watcher) watcher(now("%H:%M:%S  ") + line);
}

}  // namespace offscreen
