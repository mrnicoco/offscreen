#include "scan.h"
#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <set>
#include <thread>
#include "commands.h"
#include "platform.h"
#include "plugin.h"

namespace offscreen {

namespace fs = std::filesystem;
namespace {

constexpr auto kPatience = std::chrono::seconds(60);
fs::path pathFrom(const std::string& s) { return reinterpret_cast<const char8_t*>(s.c_str()); }

std::string utf8(const fs::path& p) { auto s = p.u8string(); return { s.begin(), s.end() }; }

// Changes when the plugin is updated.
std::string stampOf(const std::string& path) {
  std::error_code e;
  uintmax_t size = 0;
  int64_t newest = 0;
  auto look = [&](const fs::path& p) {
    if (auto s = fs::file_size(p, e); !e) size += s;
    if (auto t = fs::last_write_time(p, e); !e) newest = std::max<int64_t>(newest, t.time_since_epoch().count());
  };
  auto root = pathFrom(path);
  if (fs::is_directory(root, e)) for (auto i = fs::recursive_directory_iterator(root, e); !e && i != fs::recursive_directory_iterator(); i.increment(e)) look(i->path());
  else look(root);
  return std::to_string(size) + "-" + std::to_string(newest);
}

// Opens a file in another process, and goes on behind a plugin that crashes.
Json read(const std::string& path, const std::atomic<bool>& stop) {
  Json out = Json::array();
  for (int first = 0; first >= 0 && !stop;) {
    auto child = startChild({ "scan", path, std::to_string(first) });
    if (!child) return out;
    std::mutex lock;
    std::condition_variable news;
    auto last = std::chrono::steady_clock::now();
    bool over = false;
    std::thread watch([&] {
      std::unique_lock guard(lock);
      while (!over) {
        news.wait_for(guard, std::chrono::milliseconds(500));
        if (!over && (stop || std::chrono::steady_clock::now() - last > kPatience)) { child->kill(); return; }
      }
    });
    int at = first;
    std::string name;
    first = -1;
    bool done = false;
    for (Message m; receive(*child, m);) {
      { std::lock_guard guard(lock); last = std::chrono::steady_clock::now(); }
      if (m.json.contains("done")) { done = true; break; }
      if (m.json.contains("trying")) at = m.json["trying"], name = m.json.value("name", "");
      else out.push_back(m.json), name.clear(), ++at;
    }
    { std::lock_guard guard(lock); over = true; }
    news.notify_all(), watch.join();
    if (done || stop) break;
    if (name.empty()) { out.push_back({ { "name", utf8(pathFrom(path).stem()) }, { "problem", "it crashed or stopped answering while it was opened" } }); break; }
    out.push_back({ { "name", name }, { "problem", "it crashed or stopped answering while it was opened" } });
    first = at + 1;
  }
  return out;
}

}  // namespace

int scanFile(const std::string& path, int first) {
  takePipes();
  auto say = [](const Json& j) { pipeWrite(packed({ j, {} })); };
  std::string why;
  auto module = VST3::Hosting::Module::create(path, why);
  if (!module) { say({ { "name", utf8(pathFrom(path).stem()) }, { "problem", why } }), say({ { "done", true } }); return 0; }
  module->getFactory().setHostContext(hostContext());
  int at = -1;
  for (auto& c : module->getFactory().classInfos()) {
    if (c.category() != kVstAudioEffectClass || ++at < first) continue;
    say({ { "trying", at }, { "name", c.name() } });
    auto maker = c.vendor().empty() ? module->getFactory().info().vendor() : c.vendor();
    auto& kinds = c.subCategories();
    Json j { { "plugin", c.ID().toString() }, { "name", c.name() }, { "maker", maker }, { "version", c.version() }, { "kinds", kinds },
             { "instrument", std::find(kinds.begin(), kinds.end(), "Instrument") != kinds.end() } };
    try {
      auto plugin = new Plugin(path, c.ID().toString());  // left as it is, because some crash when they are unloaded
      j["parameters"] = plugin->describe();
    } catch (const std::exception& e) { j["problem"] = e.what(); }
    say(j);
  }
  say({ { "done", true } });
  return 0;
}

Library::Library(std::string folder) : file_(std::move(folder) + "/plugins.json") {
  std::ifstream in(pathFrom(file_), std::ios::binary);
  if (in) known_ = Json::parse(in, nullptr, false);
  if (!known_.is_object()) known_ = Json::object();
}

void Library::keep() const {
  auto draft = pathFrom(file_ + ".new");
  { std::ofstream out(draft, std::ios::binary); out << text(known_); }
  std::error_code e;
  fs::rename(draft, pathFrom(file_), e);
}

void Library::scan(const std::atomic<bool>& stop, const std::function<void(const Progress&)>& progress, const std::function<void()>& found) {
  auto paths = VST3::Hosting::Module::getModulePaths();
  std::set<std::string> here(paths.begin(), paths.end());
  if (auto* more = std::getenv("OFFSCREEN_PLUGINS_PATH")) {  // one more folder, for the tests
    std::error_code e;
    for (auto& f : fs::directory_iterator(pathFrom(more), e)) if (f.path().extension() == ".vst3") here.insert(utf8(f.path()));
  }
  {
    std::lock_guard guard(lock_);
    for (auto it = known_.begin(); it != known_.end();) it = here.count(it.key()) ? std::next(it) : known_.erase(it);
  }
  std::vector<std::pair<std::string, std::string>> fresh;  // path and stamp
  for (auto& path : here) {
    if (stop) return;
    auto stamp = stampOf(path);
    std::lock_guard guard(lock_);
    if (!known_.contains(path) || known_[path].value("stamp", "") != stamp) fresh.push_back({ path, stamp });
  }
  for (size_t i = 0; i < fresh.size(); ++i) {
    auto& [path, stamp] = fresh[i];
    if (stop) return;
    progress({ i, fresh.size(), utf8(pathFrom(path).stem()) });
    auto plugins = read(path, stop);
    if (stop) return;
    {
      std::lock_guard guard(lock_);
      known_[path] = { { "stamp", stamp }, { "plugins", plugins } };
      keep();
    }
    found();
  }
  if (!fresh.empty()) progress({ fresh.size(), fresh.size(), "" });
  std::lock_guard guard(lock_);
  keep();
}

Json Library::list() const {
  std::lock_guard guard(lock_);
  Json out = Json::array();
  for (auto& [path, file] : known_.items())
    for (auto p : file["plugins"]) p.erase("parameters"), out.push_back(p);
  return out;
}

std::string Library::pathOf(const std::string& uid) const {
  std::lock_guard guard(lock_);
  for (auto& [path, file] : known_.items()) for (auto& p : file["plugins"]) if (p.value("plugin", "") == uid) return path;
  return {};
}

std::string Library::nameOf(const std::string& uid) const {
  std::lock_guard guard(lock_);
  for (auto& [path, file] : known_.items()) for (auto& p : file["plugins"]) if (p.value("plugin", "") == uid) return p.value("name", uid);
  return uid;
}

Json Library::parameters(const std::string& uid) const {
  std::lock_guard guard(lock_);
  for (auto& [path, file] : known_.items()) for (auto& p : file["plugins"]) if (p.value("plugin", "") == uid) return p.value("parameters", Json::array());
  return Json::array();
}

}  // namespace offscreen
