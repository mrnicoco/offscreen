#include <condition_variable>
#include <csignal>
#include <cstdlib>
#include <fcntl.h>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <spawn.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include "platform.h"
#include "window.h"

extern char** environ;

namespace offscreen {
namespace {

int in = 0, out = 1;

class PosixChild : public Child {
 public:
  PosixChild(pid_t pid, int to, int from) : pid_(pid), to_(to), from_(from) {}
  ~PosixChild() override { kill(); close(to_), close(from_), waitpid(pid_, nullptr, 0); }
  bool write(const std::string& data) override {
    for (size_t done = 0; done < data.size();) {
      auto n = ::write(to_, data.data() + done, data.size() - done);
      if (n <= 0) return false;
      done += size_t(n);
    }
    return true;
  }
  size_t read(char* to, size_t most) override { auto n = ::read(from_, to, most); return n > 0 ? size_t(n) : 0; }
  bool showsWindow() const override { return false; }
  void kill() override { ::kill(pid_, SIGKILL); }

 private:
  pid_t pid_;
  int to_, from_;
};

class PosixLoop : public Loop {
 public:
  void run(std::function<void()> step) override {
    for (;;) {
      {
        std::unique_lock guard(lock_);
        auto ready = [&] { return awake_ || over_; };
        if (later_) { news_.wait_until(guard, *later_, ready); if (std::chrono::steady_clock::now() >= *later_) later_.reset(); }
        else news_.wait(guard, ready);
        if (over_) return;
        awake_ = false;
      }
      step();
    }
  }
  void wake() override { { std::lock_guard guard(lock_); awake_ = true; } news_.notify_one(); }
  void wakeIn(int ms) override { std::lock_guard guard(lock_); later_ = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms); }
  void stop() override { { std::lock_guard guard(lock_); over_ = true; } news_.notify_one(); }

 private:
  std::mutex lock_;
  std::condition_variable news_;
  bool awake_ = false, over_ = false;
  std::optional<std::chrono::steady_clock::time_point> later_;
};

}  // namespace

std::unique_ptr<Child> startChild(const std::vector<std::string>& arguments) {
  int to[2], from[2];
  if (pipe2(to, O_CLOEXEC) || pipe2(from, O_CLOEXEC)) return nullptr;
  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_adddup2(&actions, to[0], 0), posix_spawn_file_actions_adddup2(&actions, from[1], 1);
  auto self = std::filesystem::read_symlink("/proc/self/exe").string();
  std::vector<char*> args { self.data() };
  for (auto& a : arguments) args.push_back(const_cast<char*>(a.c_str()));
  args.push_back(nullptr);
  pid_t pid = 0;
  int failed = posix_spawn(&pid, self.c_str(), &actions, nullptr, args.data(), environ);
  posix_spawn_file_actions_destroy(&actions);
  close(to[0]), close(from[1]);
  if (failed) { close(to[1]), close(from[0]); return nullptr; }
  return std::make_unique<PosixChild>(pid, to[1], from[0]);
}

void takePipes() {
  prctl(PR_SET_PDEATHSIG, SIGKILL);
  in = dup(0), out = dup(1);
  int nothing = open("/dev/null", O_RDWR);
  dup2(nothing, 0), dup2(2, 1);
}
bool pipeWrite(const std::string& data) {
  static std::mutex lock;
  std::lock_guard guard(lock);
  for (size_t done = 0; done < data.size();) {
    auto n = write(out, data.data() + done, data.size() - done);
    if (n <= 0) return false;
    done += size_t(n);
  }
  return true;
}
size_t pipeRead(char* to, size_t most) { auto n = read(in, to, most); return n > 0 ? size_t(n) : 0; }

std::unique_ptr<Loop> makeLoop() { return std::make_unique<PosixLoop>(); }

// Only lets the tests go through the same steps. No window is shown. To open it again counts as leaving it.
struct NoWindow : Window {
  NoWindow(Steinberg::IPtr<Steinberg::IPlugView> v, std::function<void()> l) : view(std::move(v)), left(std::move(l)) { view->attached(nullptr, Steinberg::kPlatformTypeX11EmbedWindowID); }
  ~NoWindow() override { view->removed(); }
  void bringForward() override { view->onFocus(false), left(); }
  Steinberg::IPtr<Steinberg::IPlugView> view;
  std::function<void()> left;
};
std::unique_ptr<Window> openWindow(Plugin& plugin, const std::string&, std::function<void()>, std::function<void()> left) {
  auto view = plugin.view();
  if (!view) throw Error(plugin.name() + " has no window");
  return std::make_unique<NoWindow>(view, std::move(left));
}

std::string dataFolder() {
  auto set = getenv("OFFSCREEN_PLUGINS_DATA"), home = getenv("HOME");
  std::string folder = set ? set : std::string(home ? home : ".") + "/.offscreen-plugins";
  std::filesystem::create_directories(folder);
  return folder;
}
std::string computerName() { char name[256] {}; gethostname(name, 255); return name; }
std::string randomBytes(size_t count) {
  std::string s(count, 0);
  std::ifstream("/dev/urandom", std::ios::binary).read(s.data(), std::streamsize(count));
  return s;
}
std::string sealed(const std::string& s) { return s; }
std::string unsealed(const std::string& s) { return s; }
void openInBrowser(const std::string& url) { std::printf("open %s\n", url.c_str()), std::fflush(stdout); }
std::vector<std::string> arguments(int argc, char** argv) { return { argv + 1, argv + argc }; }

}  // namespace offscreen
