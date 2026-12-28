// Runs jobs through the test plugins, first in this process and then through a worker.
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include "awake.h"
#include "commands.h"
#include "platform.h"
#include "player.h"
#include "scan.h"
#include "sha256.h"
#include "update.h"

using namespace offscreen;

namespace {

int failures = 0;
void check(bool ok, const char* what, int line) { if (!ok) ++failures, std::fprintf(stderr, "line %d: %s\n", line, what); }
#define CHECK(...) check(bool(__VA_ARGS__), #__VA_ARGS__, __LINE__)
bool near(double a, double b, double by = 1e-4) { return std::abs(a - b) <= by; }

const std::string kTone = "0FF5C4EE000000000000000000000001";
std::string folder;                               // of the test plugins
std::string tonePath() { return folder + "/test-tone.vst3"; }

Json toneJob(Json parameters = Json::object()) {
  return { { "seconds", 3 }, { "ends", 1.5 }, { "tempo", { { 0, 120 } } }, { "chain", { { { "plugin", kTone }, { "parameters", parameters } } } },
           { "notes", { { 0.5, 1, 1, 60.05, 0.5 } } }, { "channel", 1 }, { "take", 1 } };
}
std::vector<float> all(Player& p, int64_t from = 0, int step = 9600) {
  std::vector<float> out, part;
  p.seek(from);
  for (bool end = false; !end;) end = p.render(part, step), out.insert(out.end(), part.begin(), part.end());
  return out;
}

void timing() {
  Plugin tone(tonePath(), kTone);
  Player p(toneJob(), { &tone }, nullptr);
  auto s = all(p);
  auto at = [&](int frame) { return s[size_t(2 * frame)]; };
  CHECK(at(23999) == 0), CHECK(near(at(24000), 0.505)), CHECK(near(at(71999), 0.505)), CHECK(at(72000) == 0);
  CHECK(s == all(p, 0, 777));                     // the same whatever the size of the pieces
  auto late = all(p, 48000);                      // from the middle of the note
  CHECK(near(late[0], 0.505)), CHECK(std::equal(late.begin(), late.end(), s.begin() + 2 * 48000));
}

void automation() {
  Plugin tone(tonePath(), kTone);
  Player p(toneJob({ { "48", { { 0, 0 }, { 1, 1 }, { 1.25, 0.5 } } } }), { &tone }, nullptr);
  auto s = all(p);
  auto at = [&](double t) { return s[2 * size_t(std::llround(t * kRate))] - 0.005; };
  CHECK(near(at(0.6), 0.3, 2e-3)), CHECK(near(at(0.9), 0.45, 2e-3)), CHECK(near(at(1), 0.5, 2e-3)), CHECK(near(at(1.4), 0.25, 1e-3));
}

void settings() {
  Plugin tone(tonePath(), kTone);
  auto first = tone.state();
  tone.moved.clear(), tone.change(48, 0, 0.5);
  float l[kBlock] {}, r[kBlock] {};
  Vst::ProcessContext context {};
  tone.process(l, r, context);
  auto half = tone.state();
  CHECK(half != first), CHECK(half.substr(0, 4) == "VST3");
  tone.state(""), CHECK(tone.state() == first);
  tone.state(half), CHECK(tone.state() == half);
  auto knobs = tone.describe();
  CHECK(knobs.size() >= 2 && knobs[0]["id"] == "48" && knobs[0]["name"] == "Level");
}

void chain() {                                    // Steinberg's own plugins: a piano into a delay
  auto place = std::filesystem::temp_directory_path() / hex(randomBytes(8));
  std::filesystem::create_directories(place);
  Library library(place.string());
  Json list;
  {
    std::atomic<bool> stop = false;
    library.scan(stop, [](const Progress&) {}, [] {});
    list = library.list();
  }
  auto find = [&](const std::string& name) { for (auto& p : list) if (p["name"] == name) return p["plugin"].get<std::string>(); return std::string(); };
  auto piano = find("mda Piano"), echo = find("mda Delay");
  CHECK(!piano.empty()), CHECK(!echo.empty()), CHECK(!find("Test Tone").empty());
  if (piano.empty() || echo.empty()) return;
  CHECK(library.parameters(piano).size() > 5);
  Plugin a(library.pathOf(piano), piano), b(library.pathOf(echo), echo);
  Json job { { "seconds", 4 }, { "ends", 1 }, { "tempo", { { 0, 120 } } }, { "chain", { { { "plugin", piano } }, { { "plugin", echo } } } },
             { "notes", { { 0, 1, 1, 60, 0.8 }, { 0.5, 0.5, 0.5, 67, 0.8 } } }, { "channel", 1 } };
  Player p(job, { &a, &b }, nullptr);
  auto s = all(p);
  float peak = 0;
  for (auto x : s) peak = std::max(peak, std::abs(x));
  CHECK(peak > 0.01f && peak < 4);
  CHECK(s == all(p));                             // nothing is left of the first time
}

struct Worker {
  std::unique_ptr<Child> child = startChild({ "worker" });
  void say(const Json& j) { child->write(packed({ j, {} })); }
  Message next(const char* type) {
    for (Message m; receive(*child, m);) if (m.json["type"] == type) return m; else if (m.json["type"] == "problem") std::fprintf(stderr, "%s\n", text(m.json).c_str());
    return { { { "type", "gone" } }, {} };
  }
  void job(int id, const Json& job, const std::string& state = "") {
    say({ { "do", "job" }, { "id", id }, { "layer", "test" }, { "job", job }, { "paths", { tonePath() } }, { "states", { state } }, { "input", "" } });
  }
};

void throughWorker() {
  Worker w;
  w.job(1, toneJob()), w.say({ { "do", "render" }, { "id", 1 }, { "from", 0 }, { "to", 144000 } });
  CHECK(w.next("loaded").json["id"] == 1);
  std::string sound;
  for (;;) {
    auto m = w.next("piece");
    if (m.json["type"] == "gone") { CHECK(false); return; }
    sound += m.bytes.empty() ? std::string(m.json["frames"].get<size_t>() * 8, 0) : m.bytes;
    if (m.json["end"]) break;
  }
  Plugin tone(tonePath(), kTone);
  Player p(toneJob(), { &tone }, nullptr);
  auto s = all(p);
  CHECK(sound == std::string(reinterpret_cast<char*>(s.data()), s.size() * 4));

  // The window of the test plugin turns its level to 0.25.
  w.say({ { "do", "window" }, { "id", 1 }, { "index", 0 }, { "open", true } });
  auto m = w.next("changed");
  CHECK(m.json["moved"] == Json { { "48", 0.25 } }), CHECK(m.json["holding"] == false);
  auto file = (std::filesystem::temp_directory_path() / (hex(sha256(m.bytes)) + ".vstpreset")).string();
  std::ofstream(file, std::ios::binary) << m.bytes;
  w.job(2, toneJob(), file), w.say({ { "do", "render" }, { "id", 2 }, { "from", 48000 }, { "to", 57600 } });
  m = w.next("piece");
  float x = 0;
  if (m.bytes.size() > 4) std::memcpy(&x, m.bytes.data(), 4);
  CHECK(m.json["id"] == 2), CHECK(near(x, 0.13));
  w.job(3, toneJob()), w.say({ { "do", "render" }, { "id", 3 }, { "from", 48000 }, { "to", 57600 } });
  m = w.next("piece");                            // and without the file, the first sound is back
  if (m.bytes.size() > 4) std::memcpy(&x, m.bytes.data(), 4);
  CHECK(near(x, 0.505));

  w.job(4, toneJob({ { "7", { { 0, 1 } } } })), w.say({ { "do", "render" }, { "id", 4 }, { "from", 0 }, { "to", 9600 } });
  CHECK(w.next("piece").json["type"] == "gone");  // it crashed, and this program goes on
}

void versions() {
  std::string ours = "2026-12-28 f2128a5";
  CHECK(isNewer("2026-12-28 0a9c4d1", ours) && isNewer("2027-01-02 0a9c4d1", ours));
  CHECK(!isNewer(ours, ours) && !isNewer("2026-12-27 0a9c4d1", ours));
  CHECK(!isNewer("2027-01-02 0a9c4d1", "own build") && !isNewer("2027-01-02 \"&calc", ours));
}

void digests() {
  CHECK(hex(sha256("")) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  CHECK(hex(sha256(std::string(1000, 'a'))) == "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
  CHECK(base64url("\xfb\xff") == "-_8");
}

void awake() {
  using namespace std::chrono_literals;
  const Power mains {}, battery { false, false, true, 80 }, low { false, false, true, 20 }, saving { false, true, true, 80 };
  const AwakeWish never {}, two { 120 }, always { AwakeWish::kAlways }, anywhere { AwakeWish::kAlways, true };
  CHECK(!whySleep(never, mains, 0s, 0s).empty());
  CHECK(whySleep(two, mains, 119min, 0s).empty()), CHECK(!whySleep(two, mains, 120min, 0s).empty());
  CHECK(whySleep(always, mains, 1000h, 29min).empty()), CHECK(!whySleep(always, mains, 0s, 30min).empty());
  CHECK(!whySleep(always, battery, 0s, 0s).empty()), CHECK(whySleep(anywhere, battery, 0s, 0s).empty());
  CHECK(!whySleep(anywhere, low, 0s, 0s).empty()), CHECK(!whySleep(anywhere, saving, 0s, 0s).empty());

  auto place = std::filesystem::temp_directory_path() / hex(randomBytes(8));
  std::filesystem::create_directories(place);
  bool keeps = true;
  auto heard = [&](const std::string&, bool k) { keeps = k; };
  {
    Awake a(place.string(), heard);
    a.check();
    CHECK(a.wish().minutes == AwakeWish::kNever), CHECK(!keeps);  // nobody asked for it
    a.wish(anywhere);
    CHECK(whySleep(anywhere, power(), 0s, 0s).empty() == keeps);
  }
  CHECK(Awake(place.string(), heard).wish().minutes == AwakeWish::kAlways), CHECK(Awake(place.string(), heard).wish().onBattery);
  for (auto broken : { "", "{", R"({"minutes": "x", "on_battery": 3})", R"({"minutes": 7})" }) {
    std::ofstream(place / "awake.json") << broken;
    auto w = Awake(place.string(), heard).wish();
    CHECK(w.minutes == AwakeWish::kNever && !w.onBattery);
  }
}

}  // namespace


int main(int argc, char** argv) {
  auto args = arguments(argc, argv);              // the tests start themselves as a worker
  if (args.size() == 1 && args[0] == "worker") return offscreen::worker();
  if (args.size() == 3 && args[0] == "scan") return scanFile(args[1], std::stoi(args[2]));
  folder = args.at(0);
  digests(), versions(), awake(), timing(), automation(), settings(), chain(), throughWorker();
  std::printf(failures ? "%d checks failed\n" : "all checks passed\n", failures);
  std::fflush(stdout);
  std::_Exit(failures ? 1 : 0);
}
