#include "awake.h"
#include <algorithm>
#include <filesystem>
#include <fstream>
#include "log.h"

namespace offscreen {

namespace {
constexpr int kLowBattery = 20;                   // percent
constexpr auto kUnreached = std::chrono::minutes(30);
std::filesystem::path pathFrom(const std::string& s) { return reinterpret_cast<const char8_t*>(s.c_str()); }
}  // namespace

std::string whySleep(const AwakeWish& wish, const Power& power, std::chrono::seconds unused, std::chrono::seconds unreached) {
  if (wish.minutes == AwakeWish::kNever) return "Windows decides";
  if (!power.mains) {
    if (!wish.onBattery) return "it runs on battery";
    if (power.saving) return "the battery saver is on";
    if (power.charge <= kLowBattery) return "the battery is low";
  }
  if (unreached >= kUnreached) return "the server has been out of reach for 30 minutes";
  if (wish.minutes != AwakeWish::kAlways && unused >= std::chrono::minutes(wish.minutes)) return "nobody has used it for a while";
  return {};
}

Awake::Awake(std::string folder, std::function<void(const std::string&, bool)> changed) : file_(std::move(folder) + "/awake.json"), changed_(std::move(changed)) {
  std::ifstream in(pathFrom(file_), std::ios::binary);
  auto j = Json::parse(in, nullptr, false);
  if (!j.is_object()) return;
  auto minutes = j.find("minutes"), battery = j.find("on_battery");
  if (minutes != j.end() && minutes->is_number_integer() && std::ranges::count(AwakeWish::kChoices, minutes->get<int>())) wish_.minutes = minutes->get<int>();
  wish_.onBattery = battery != j.end() && *battery == true;
}
Awake::~Awake() { keepAwake(false); }

AwakeWish Awake::wish() { std::lock_guard guard(lock_); return wish_; }
void Awake::wish(const AwakeWish& w) {
  std::lock_guard guard(lock_);
  wish_ = w, used_ = Clock::now();                // the time starts now
  std::ofstream(pathFrom(file_), std::ios::binary) << Json { { "minutes", w.minutes }, { "on_battery", w.onBattery } }.dump();
  decide();
}

void Awake::used() {
  std::lock_guard guard(lock_);
  auto before = std::exchange(used_, Clock::now());
  if (used_ - before > std::chrono::minutes(1)) decide(true);  // the PC may have slept meanwhile, and nobody was there when it woke
}
void Awake::reached() { std::lock_guard guard(lock_); reached_ = Clock::now(); }
void Awake::woke() { std::lock_guard guard(lock_); decide(true); }
void Awake::check() {
  std::lock_guard guard(lock_);
  if (Clock::now() - checked_ >= std::chrono::seconds(1)) decide();
}

void Awake::decide(bool again) {
  auto now = checked_ = Clock::now();
  auto why = whySleep(wish_, power(), std::chrono::duration_cast<std::chrono::seconds>(now - used_), std::chrono::duration_cast<std::chrono::seconds>(now - reached_));
  bool keep = why.empty();
  if (again && keeps_) keepAwake(false), keeps_ = false;
  if (keep != keeps_) {
    if (keepAwake(keep)) keeps_ = keep;
    else if (keep) why = "Windows refused to keep it awake";
  }
  auto says = keeps_ ? "This PC stays awake. The screen may still turn off." : "This PC may sleep: " + why + ".";
  if (says == said_) return;
  if (!said_.empty() || wish_.minutes != AwakeWish::kNever) log(says);
  said_ = says;
  if (changed_) changed_(says, keeps_);
}

}  // namespace offscreen
