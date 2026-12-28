// The program that stays on: keeps the connection to the server and one process for each layer that plays plugins.
// PROTOCOL.md describes what goes over the connection.
#pragma once
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <functional>
#include <map>
#include <memory>
#include <set>
#include <thread>
#include "awake.h"
#include "net.h"
#include "platform.h"
#include "scan.h"
#include "update.h"

namespace offscreen {

struct Settings {                                 // settings.json in the data folder
  std::string server;
  Keys keys;
  bool updates = true;                            // whether the program updates itself
  static Settings load(const std::string& folder);
  void save(const std::string& folder) const;
};

// Does one thing after the other, beside everything else.
class Carrier {
 public:
  Carrier() : thread_([this] { run(); }) {}
  ~Carrier() { { std::lock_guard guard(lock_); stop_ = true; } news_.notify_all(), thread_.join(); }
  void add(std::function<void()> t) { { std::lock_guard guard(lock_); tasks_.push_back(std::move(t)); } news_.notify_all(); }

 private:
  void run() {
    for (std::unique_lock guard(lock_);;) {
      news_.wait(guard, [&] { return stop_ || !tasks_.empty(); });
      if (stop_) return;
      auto t = std::move(tasks_.front());
      tasks_.pop_front(), guard.unlock(), t(), guard.lock();
    }
  }
  std::mutex lock_;
  std::condition_variable news_;
  std::deque<std::function<void()>> tasks_;
  bool stop_ = false;
  std::thread thread_;
};

class Host {
 public:
  // `status` gets a line for the person each time the connection changes, and `searching` one about the search for
  // plugins, with how far it is from 0 to 1. At the end that is 1. `awake` is in awake.h.
  Host(std::string folder, std::function<void(const std::string&)> status, std::function<void(const std::string&, double)> searching,
    std::function<void(const std::string&, bool)> awake = {});
  ~Host();
  void connect(const std::string& server);        // logs in if needed, and connects again whenever the line is cut
  void scan();                                    // looks for new plugins
  void update(bool alone);                        // whether the program updates itself
  Awake& awake() { return awake_; }
  Json plugins() const { return library_.list(); }

 private:
  using Clock = std::chrono::steady_clock;
  struct Layer;
  using Task = std::function<void()>;
  void post(Task t);
  void think();                                   // the one thread that touches the layers
  void stayConnected();
  void look();
  void heard(const std::string& data, bool isText);
  void obey(const Json& j);
  void fileCame(const std::string& project, const std::string& file, const std::string& why);
  std::string server();
  std::string token();                            // for a request. Renewed before it ends
  void deliver(const std::string& name, const std::string& project, const std::string& key);  // a finished bake
  std::string bakePath(const std::string& key) const { return folder_ + "/cache/" + key + ".wav"; }
  std::string cached(const std::string& project, const std::string& file) const;
  void prepare(const std::string& name, Layer& l);
  void pump(const std::string& name, Layer& l);
  void answered(const std::string& name, int life, Message m);
  void ended(const std::string& name, int life);
  void drop(Layer& l);                            // ends the process of a layer
  void problem(const std::string& name, const std::string& message, bool crashed = false);
  void say(const Json& j) { link_.send(text(j), true); }
  Json hello(const char* type);                   // what this computer is and has
  void sayPlugins(const char* type) { say(hello(type)); }
  void sayProgress();
  std::string summary() const;                    // how many plugins there are
  void tell(const std::string& s);
  std::string called(const std::string& name) const;  // the layer and its plugins, for the log

  std::string folder_;
  std::function<void(const std::string&)> status_;
  std::function<void(const std::string&, double)> searching_;
  Progress progress_ {};                          // of the search
  Library library_;
  Settings settings_;
  Awake awake_;
  Link link_;
  std::map<std::string, std::unique_ptr<Layer>> layers_;
  std::set<std::string> coming_;                  // files on their way
  std::set<std::string> going_;                   // bakes on their way
  int lives_ = 0;
  int leaving_ = 0;                               // settings of plugins on their way
  std::atomic<Clock::rep> played_ { 0 };          // when something last played, loaded, or showed a window

  std::mutex login_;                              // for the settings and the token
  std::string token_;
  Clock::time_point tokenUntil_ {};

  std::mutex lock_;
  std::condition_variable news_;
  std::deque<Task> tasks_;
  std::atomic<bool> stop_ { false }, abandon_ { false }, again_ { true }, looked_ { false };
  std::string wanted_, said_;
  bool changedServer_ = false;
  std::unique_ptr<Updater> updater_;
  std::unique_ptr<Carrier> small_, large_;        // a long bake must not hold up the settings of a knob
  std::thread thinker_, connector_, looker_;
};

}  // namespace offscreen
