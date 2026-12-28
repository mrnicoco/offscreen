#include "files.h"
#include <filesystem>
#include <fstream>
#include <iterator>
#include <map>
#include <mutex>
#include "wav.h"

namespace offscreen {
namespace {

struct Given { std::string data; std::shared_ptr<const Recording> recording; };
std::mutex lock;
std::map<std::string, Given> given;
std::map<std::string, std::weak_ptr<const Recording>> known;

bool isWav(const std::string& data) { return data.size() > 12 && !data.compare(0, 4, "RIFF") && !data.compare(8, 4, "WAVE"); }

}  // namespace

std::optional<std::string> readFile(const std::string& path) {
  {
    std::lock_guard guard(lock);
    if (auto it = given.find(path); it != given.end()) return it->second.data;
  }
#ifndef __EMSCRIPTEN__
  std::ifstream in(path, std::ios::binary);
  if (in) return std::string((std::istreambuf_iterator<char>(in)), {});
#endif
  return {};
}

bool hasFile(const std::string& path) {
  std::lock_guard guard(lock);
  if (given.count(path)) return true;
#ifdef __EMSCRIPTEN__
  return false;  // there is no disk
#else
  std::error_code none;
  return std::filesystem::exists(path, none);
#endif
}

std::shared_ptr<const Recording> recordingAt(const std::string& path) {
  {
    std::lock_guard guard(lock);
    if (auto it = given.find(path); it != given.end() && it->second.recording) return it->second.recording;
    if (auto r = known[path].lock()) return r;
  }
  auto data = readFile(path);
  if (!data) throw Error("cannot open the recording " + path);
  auto r = readWav(*data, path);
  std::lock_guard guard(lock);
  known[path] = r;
  return r;
}

void giveFile(const std::string& path, std::string data) {
  Given g;
  if (isWav(data)) g.recording = readWav(data, path);  // only the samples are kept
  else g.data = std::move(data);
  std::lock_guard guard(lock);
  given[path] = std::move(g);
}

void giveLength(const std::string& path, size_t frames, int rate) {
  auto r = std::make_shared<Recording>();
  if (rate < 1) throw Error(path + ": the rate must be above 0");
  r->rate = rate, r->frames = frames;
  std::lock_guard guard(lock);
  given[path] = { "", r };
}

void forgetFile(const std::string& path) {
  std::lock_guard guard(lock);
  given.erase(path);
}

}  // namespace offscreen
