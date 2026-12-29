#include <condition_variable>
#include <csignal>
#include <cstdlib>
#include <fcntl.h>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <pthread.h>
#include <sched.h>
#include <spawn.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <thread>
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

struct PosixPace : Pace {
  PosixPace() { sched_param p {}; p.sched_priority = 20, pthread_setschedparam(pthread_self(), SCHED_FIFO, &p); }  // where that is allowed
  void until(std::chrono::steady_clock::time_point t) override { std::this_thread::sleep_until(t); }
};
std::unique_ptr<Pace> makePace() { return std::make_unique<PosixPace>(); }
void hurry(bool) {}

// A window that nobody sees: a grey area, a white square where the mouse is, and a menu as long as the right button is held.
struct NoScreen : Screen {
  void begin() override {}
  void end() override {}
  void release() override { menu = false; }
  static Pane pane(int64_t id, Area at, uint32_t colour) { return { id, at, std::vector<uint32_t>(size_t(at.wide * at.high), colour) }; }
  std::vector<Pane> look() override {
    std::vector<Pane> out { pane(1, { 0, 0, 300, 200 }, 0x707070) };
    for (int i = 0; i < 400; ++i)
      if (int px = x + i % 20, py = y + i / 20; px >= 0 && px < 300 && py >= 0 && py < 200) out[0].pixels[size_t(py * 300 + px)] = 0xFFFFFF;
    if (menu) out.push_back(pane(2, { 250, 150, 120, 90 }, 0x2060C0));
    return out;
  }
  std::string picture(const Pane& p, const Area& a) override {  // a BMP file
    size_t row = size_t(a.wide * 3 + 3) / 4 * 4;
    std::string f = "BM";
    putSize(f, 54 + row * size_t(a.high)), putSize(f, 0), putSize(f, 54), putSize(f, 40), putSize(f, size_t(a.wide)), putSize(f, size_t(a.high)), putSize(f, 1 | 24 << 16);
    f.resize(54);
    for (int r = a.high; r-- > 0; f.resize((f.size() - 54 + row - 1) / row * row + 54))
      for (int c = 0; c < a.wide; ++c) {
        auto v = p.pixels[size_t((a.y + r) * p.at.wide + a.x + c)];
        f += char(v), f += char(v >> 8), f += char(v >> 16);
      }
    return f;
  }
  void act(const Json& e) override {
    if (e.contains("x")) x = e["x"].get<int>(), y = e["y"].get<int>();
    if (e.value("button", 0) == 2) menu = e["do"] == "down";
    if (e["do"] == "key") x = y = 0;
  }
  int x = 0, y = 0;
  bool menu = false;
};

// Only lets the tests go through the same steps. No window is shown. To open it again counts as leaving it.
struct NoWindow : Window {
  NoWindow(Steinberg::IPtr<Steinberg::IPlugView> v, std::function<void()> l) : view(std::move(v)), left(std::move(l)) { view->attached(nullptr, Steinberg::kPlatformTypeX11EmbedWindowID); }
  ~NoWindow() override { view->removed(); }
  void bringForward() override { view->onFocus(false), left(); }
  std::shared_ptr<Screen> screen() override { return std::make_shared<NoScreen>(); }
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
Power power() { return {}; }
bool keepAwake(bool) { return true; }
void openInBrowser(const std::string& url) { std::printf("open %s\n", url.c_str()), std::fflush(stdout); }
std::vector<std::string> arguments(int argc, char** argv) { return { argv + 1, argv + argc }; }

}  // namespace offscreen
