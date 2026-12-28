// Goes through all plugins installed here, as the host would: finds them, plays each instrument, and opens each window.
// With a folder, it also leaves a WAV file of each instrument there. Prints a table.
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <thread>
#include "commands.h"
#include "platform.h"
#include "scan.h"

using namespace offscreen;
using Clock = std::chrono::steady_clock;
namespace fs = std::filesystem;

namespace {

double since(Clock::time_point t) { return std::chrono::duration<double>(Clock::now() - t).count(); }

void writeWav(const fs::path& path, const std::string& sound) {
  std::string head = "RIFF";
  auto u16 = [&](unsigned x) { head += char(x & 255), head += char(x >> 8); };
  putSize(head, 36 + sound.size()), head += "WAVEfmt ", putSize(head, 16), u16(3), u16(2), putSize(head, kRate), putSize(head, kRate * 8), u16(8), u16(32), head += "data", putSize(head, sound.size());
  std::ofstream(path, std::ios::binary) << head << sound;
}

// Waits for an answer, but not forever.
Message next(Child& child, const std::string& type) {
  std::mutex lock;
  std::condition_variable news;
  bool over = false;
  std::thread watch([&] { std::unique_lock guard(lock); if (!news.wait_for(guard, std::chrono::seconds(60), [&] { return over; })) child.kill(); });
  Message m;
  bool got = false;
  while (!got && receive(child, m)) got = m.json["type"] == type || m.json["type"] == "problem";
  { std::lock_guard guard(lock); over = true; }
  news.notify_all(), watch.join();
  if (!got) return { { { "type", "gone" }, { "message", "it crashed or stopped answering" } }, {} };
  return m;
}

}  // namespace

int main(int argc, char** argv) {
  auto args = arguments(argc, argv);
  if (args.size() == 1 && args[0] == "worker") return worker();
  if (args.size() == 3 && args[0] == "scan") return scanFile(args[1], std::stoi(args[2]));
  auto began = Clock::now();
  Library library(dataFolder());
  library.scan(false, [](const Progress& p) { if (!p.name.empty()) std::printf("%zu of %zu: %s\n", p.done + 1, p.of, p.name.c_str()); }, [] {});
  std::printf("the search took %.1f s\n\n%-28s %-9s %7s %7s %8s %8s %7s  %s\n", since(began), "plugin", "", "knobs", "load s", "x speed", "again s", "peak", "window");
  int bad = 0;
  for (auto& p : library.list()) {
    auto name = p["name"].get<std::string>();
    if (p.contains("problem")) { ++bad, std::printf("%-28s %s\n", name.c_str(), p["problem"].get<std::string>().c_str()); continue; }
    auto uid = p["plugin"].get<std::string>();
    bool instrument = p["instrument"];
    Json notes = Json::array();
    if (instrument) for (int i = 0; i < 16; ++i) notes.push_back({ i * 0.5, 0.45, 0.45, 48 + i * 7 % 24, 0.8 });
    Json job { { "seconds", 10 }, { "ends", 8 }, { "tempo", { { 0, 120 } } }, { "chain", { { { "plugin", uid } } } }, { "notes", notes }, { "channel", 1 } };
    auto child = startChild({ "worker" });
    auto say = [&](const Json& j) { child->write(packed({ j, {} })); };
    auto ask = [&](int id, int from, int to) {
      say({ { "do", "job" }, { "id", id }, { "layer", "tour" }, { "job", job }, { "paths", { library.pathOf(uid) } }, { "states", { "" } }, { "input", "" } });
      say({ { "do", "render" }, { "id", id }, { "from", from }, { "to", to } });
    };
    auto start = Clock::now();
    ask(1, 0, 10 * kRate);
    auto m = next(*child, "loaded");
    double load = since(start), speed = 0, again = 0;
    start = Clock::now();
    std::string sound;
    while (m.json["type"] == "loaded" || (m.json["type"] == "piece" && !m.json["end"])) {
      m = next(*child, "piece");
      if (m.json["type"] == "piece") sound += m.bytes.empty() ? std::string(m.json["frames"].get<size_t>() * 8, 0) : m.bytes;
    }
    speed = double(sound.size()) / 8 / kRate / since(start);
    float peak = 0;
    for (size_t i = 0; i + 4 <= sound.size(); i += 4) { float x; std::memcpy(&x, &sound[i], 4), peak = std::max(peak, std::abs(x)); }
    std::string window = "-";
    if (m.json["type"] == "piece") {               // a change in the middle: how long until its first sound
      start = Clock::now();
      ask(2, 5 * kRate, 6 * kRate);
      m = next(*child, "piece"), again = since(start);
    }
    if (m.json["type"] == "piece") {
      say({ { "do", "window" }, { "id", 2 }, { "index", 0 }, { "open", true } });
      auto w = next(*child, "window");
      window = w.json["type"] == "window" ? "opened" : w.json["message"].get<std::string>();
      if (window == "opened") {
        std::this_thread::sleep_for(std::chrono::milliseconds(1500));
        if (args.size() > 1 && std::system((args[1] + " \"" + args[0] + "/" + name + ".png\"").c_str())) window += ", no picture";  // takes a picture
      }
    } else ++bad, window = m.json["message"].get<std::string>();
    if (instrument && peak < 1e-4f) ++bad, window += ", SILENT";
    if (!args.empty() && instrument) writeWav(fs::path(reinterpret_cast<const char8_t*>((args[0] + "/" + name + ".wav").c_str())), sound);
    std::printf("%-28s %-9s %7zu %7.2f %8.1f %8.2f %7.3f  %s\n", name.c_str(), instrument ? "plays" : "effect", library.parameters(uid).size(), load, speed, again, peak, window.c_str());
    std::fflush(stdout);
  }
  std::printf("\n%d with a problem\n", bad);
  std::fflush(stdout);
  std::_Exit(bad ? 1 : 0);
}
