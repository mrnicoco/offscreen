// What Windows and Linux do differently. Linux is there to test on a machine without Windows.
#pragma once
#include <atomic>
#include <chrono>
#include <functional>
#include <memory>
#include <string>
#include <vector>
#include "frames.h"

namespace offscreen {

// Another process of this program, with pipes to it. It ends when this object goes, or when this program does.
class Child {
 public:
  virtual ~Child() = default;              // stops it at once
  virtual bool write(const std::string& data) = 0;
  virtual size_t read(char* to, size_t most) = 0;  // 0 once it has ended
  virtual bool showsWindow() const = 0;    // so it may be waiting for the person
  virtual void kill() = 0;
};
std::unique_ptr<Child> startChild(const std::vector<std::string>& arguments);
inline bool receive(Child& child, Message& out) {
  auto all = [&](char* to, size_t count) {
    while (count) {
      auto n = child.read(to, count);
      if (!n) return false;
      to += n, count -= n;
    }
    return true;
  };
  char head[8];
  if (!all(head, 8) || getSize(head) > 256u << 20 || getSize(head + 4) > 1u << 30) return false;
  std::string j(getSize(head), 0);
  out.bytes.resize(getSize(head + 4));
  if (!all(j.data(), j.size()) || !all(out.bytes.data(), out.bytes.size())) return false;
  out.json = Json::parse(j, nullptr, false);
  return !out.json.is_discarded();
}

// In the child: takes the pipes for itself, so that a plugin that prints something does not break the messages.
void takePipes();
bool pipeWrite(const std::string& data);
size_t pipeRead(char* to, size_t most);

// Runs `step` on the main thread each time `wake` is called, also while a menu or the frame of a window is held.
class Loop {
 public:
  virtual ~Loop() = default;
  virtual void run(std::function<void()> step) = 0;
  virtual void wake() = 0;                 // from any thread
  virtual void wakeIn(int milliseconds) = 0;  // from the main thread
  virtual void stop() = 0;
};
std::unique_ptr<Loop> makeLoop();

// Wakes the thread that made it at exact moments, and before all others, because somebody hears it.
class Pace {
 public:
  virtual ~Pace() = default;
  virtual void until(std::chrono::steady_clock::time_point t) = 0;
};
std::unique_ptr<Pace> makePace();
void hurry(bool yes);                      // this whole process, with the threads of its plugins

std::string dataFolder();                  // where the program keeps its files
std::string computerName();
std::string randomBytes(size_t count);
std::string sealed(const std::string& secret);    // only this person on this computer can read it, where Windows allows
std::string unsealed(const std::string& secret);

struct Power { bool mains = true, saving = false, battery = false; int charge = 100; };  // `battery`: there is one. `charge` in percent
Power power();
bool keepAwake(bool yes);                  // the PC, but not its screen. Windows forgets it when the program ends, however that happens

void openInBrowser(const std::string& url);
std::vector<std::string> arguments(int argc, char** argv);

}  // namespace offscreen
