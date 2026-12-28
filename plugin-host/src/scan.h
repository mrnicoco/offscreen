// Finds the plugins of this computer. Each file is opened in its own process, because some crash or wait forever.
#pragma once
#include <atomic>
#include <functional>
#include <mutex>
#include "frames.h"

namespace offscreen {

struct Progress { size_t done, of; std::string name; };  // `name` is the file that is opened now, and empty at the end

class Library {
 public:
  explicit Library(std::string folder);    // remembers what it found, until a plugin is updated
  // Reads what is new. Tells before each file how far it is, and calls `found` after it.
  void scan(const std::atomic<bool>& stop, const std::function<void(const Progress&)>& progress, const std::function<void()>& found);

  // {"plugin", "name", "maker", "version", "kinds": ["Instrument", "Synth"], "instrument"}, or a "problem"
  Json list() const;
  std::string pathOf(const std::string& uid) const;  // empty if it is not there
  std::string nameOf(const std::string& uid) const;  // the class if it is not there
  Json parameters(const std::string& uid) const;

 private:
  void keep() const;
  mutable std::mutex lock_;
  std::string file_;
  Json known_ = Json::object();            // path -> {"stamp", "plugins": [...]}
};

}  // namespace offscreen
