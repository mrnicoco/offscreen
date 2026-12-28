#include "update.h"
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <regex>
#include "log.h"
#include "net.h"
#include "sha256.h"

namespace offscreen {

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

namespace {

constexpr auto kOften = std::chrono::hours(6), kAgain = std::chrono::hours(1);
constexpr double kCalm = 300, kCalmAsked = 3;     // seconds without anything to play, before the program is replaced

fs::path pathFrom(const std::string& s) { return reinterpret_cast<const char8_t*>(s.c_str()); }
std::string contentOf(const std::string& path) {
  std::ifstream in(pathFrom(path), std::ios::binary);
  return { std::istreambuf_iterator<char>(in), {} };
}
std::string source() {
  auto* other = std::getenv("OFFSCREEN_PLUGINS_RELEASE");  // for the tests
  return other ? other : "https://github.com/mrnicoco/offscreen/releases/download/plugin-program";
}

}  // namespace

bool isNewer(const std::string& theirs, const std::string& ours) {
  static const std::regex form("\\d{4}-\\d\\d-\\d\\d [0-9a-f]{7,40}");
  return std::regex_match(theirs, form) && std::regex_match(ours, form) && theirs != ours && theirs.substr(0, 10) >= ours.substr(0, 10);
}

Updater::Updater(std::string folder, bool alone, std::function<double()> calm, std::function<void()> changed, std::function<void(const std::string&)> problem)
    : folder_(std::move(folder)), alone_(alone), calm_(std::move(calm)), changed_(std::move(changed)), problem_(std::move(problem)) {
  if (can()) thread_ = std::thread([this] { run(); });
}
Updater::~Updater() {
  { std::lock_guard guard(lock_); stop_ = true; }
  news_.notify_all();
  if (thread_.joinable()) thread_.join();
}
void Updater::now() { { std::lock_guard guard(lock_); asked_ = true; } news_.notify_all(); }
void Updater::alone(bool yes) { { std::lock_guard guard(lock_); alone_ = yes; } news_.notify_all(); }

Json Updater::state() {
  if (!can()) return {};
  std::lock_guard guard(lock_);
  return { { "state", state_ }, { "version", version_ } };
}
void Updater::set(const std::string& state, const std::string& version) {
  {
    std::lock_guard guard(lock_);
    if (state == state_ && version == version_) return;
    state_ = state, version_ = version;
  }
  changed_();
}

void Updater::run() {
  fs::create_directories(pathFrom(folder_));
  auto next = Clock::now() + std::chrono::seconds(5);
  std::unique_lock guard(lock_);
  if (news_.wait_until(guard, next, [&] { return stop_; })) return;
  // The process that installed this version waits for this file, and brings the one before back if it does not come.
  std::ofstream(pathFrom(folder_ + "/started.txt"), std::ios::binary) << kVersion;
  if (auto failed = contentOf(folder_ + "/failed.txt"); isNewer(failed, kVersion)) guard.unlock(), set("failed", failed), guard.lock();
  while (!stop_) {
    bool asked = asked_;
    if ((asked && state_ != "ready") || (alone_ && Clock::now() >= next)) {
      guard.unlock();
      next = Clock::now() + kOften;
      try { check(asked); }
      catch (const std::exception& e) {
        log(std::string("The program could not be updated: ") + e.what());
        next = Clock::now() + kAgain;
        set("none", "");
        if (asked) problem_(std::string("the program could not be updated: ") + e.what());
      }
      guard.lock();
      if (asked && state_ != "ready") asked_ = false;
    }
    if (state_ == "ready" && (asked_ || alone_)) {
      auto version = version_;
      guard.unlock();
      if (calm_() >= (asked ? kCalmAsked : kCalm)) {
        log("Installing version " + version);
        set("installing", version);
        if (startUpdate(folder_, version)) {      // which ends this process
          guard.lock();
          if (news_.wait_for(guard, std::chrono::minutes(8), [&] { return stop_; })) return;
          guard.unlock();
        }
        set("failed", version);
        guard.lock(), asked_ = false, guard.unlock();
      }
      guard.lock();
    }
    news_.wait_for(guard, std::chrono::seconds(1), [&] { return stop_; });
  }
}

void Updater::check(bool asked) {
  auto about = folder_ + "/latest.json", setup = folder_ + "/offscreen-plugins-setup.exe";
  download(source(), {}, "/latest.json", about);
  auto j = Json::parse(contentOf(about));
  auto version = j.at("version").get<std::string>(), hash = j.at("sha256").get<std::string>();
  if (!isNewer(version, kVersion)) return set("none", "");
  if (!asked && contentOf(folder_ + "/failed.txt") == version) return set("failed", version);
  if (hex(sha256(contentOf(setup))) != hash) {
    set("loading", version);
    download(source(), {}, "/offscreen-plugins-setup.exe", setup);
    if (hex(sha256(contentOf(setup))) != hash) {
      fs::remove(pathFrom(setup));
      throw Error("the new version arrived damaged");
    }
  }
  log("Version " + version + " is here. It is installed when nothing plays");
  set("ready", version);
}

#ifndef _WIN32
bool Updater::can() { return std::getenv("OFFSCREEN_PLUGINS_INSTALLED"); }  // for the tests
bool startUpdate(const std::string&, const std::string& version) { log("This is where Windows would install " + version); return false; }
int finishUpdate(const std::string&, const std::string&) { return 1; }
#endif

}  // namespace offscreen
