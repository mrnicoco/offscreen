// Runs jobs through the test plugins, first in this process and then through a worker.
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <rtc/rtc.hpp>
#include "awake.h"
#include "commands.h"
#include "platform.h"
#include "player.h"
#include "scan.h"
#include "sha256.h"
#include "update.h"

using namespace offscreen;
using Clock = std::chrono::steady_clock;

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

// A page, as far as the worker can tell.
struct Page {
  rtc::PeerConnection peer;
  std::shared_ptr<rtc::DataChannel> channel;
  std::mutex lock;
  std::condition_variable news;
  std::string offer;
  bool open = false, ended = false;
  float heard = 0;                                // the last sample
  uint32_t last = 0, packets = 0, gaps = 0;
  Clock::time_point pong {};

  Page() {
    peer.onGatheringStateChange([this](auto state) {
      if (state == rtc::PeerConnection::GatheringState::Complete) change([&] { offer = std::string(*peer.localDescription()); });
    });
    rtc::DataChannelInit fast;
    fast.reliability.unordered = true, fast.reliability.maxRetransmits = 0;
    channel = peer.createDataChannel("live", fast);
    channel->onOpen([this] { change([&] { open = true; }); });
    channel->onClosed([this] { change([&] { ended = true; }); });
    channel->onMessage([this](rtc::binary b) {
      change([&] {
        auto kind = int(b[0]);
        if (kind == 4) return void(pong = Clock::now());
        uint32_t number;
        std::memcpy(&number, &b[4], 4);
        if (packets++ && kind != 3 && number != last + 1) ++gaps;
        last = number, heard = 0;
        if (kind == 1) std::memcpy(&heard, &b[b.size() - 4], 4);
      });
    }, nullptr);
  }
  void change(std::function<void()> f) { { std::lock_guard guard(lock); f(); } news.notify_all(); }
  bool until(std::function<bool()> fits, int ms = 5000) { std::unique_lock guard(lock); return news.wait_for(guard, std::chrono::milliseconds(ms), fits); }
  void keys(uint32_t from, std::vector<std::array<int, 3>> events) {
    rtc::binary b(8 + 4 * events.size());
    b[0] = std::byte(1), b[1] = std::byte(events.size()), std::memcpy(&b[4], &from, 4);
    for (size_t i = 0; i < events.size(); ++i) for (size_t k = 0; k < 3; ++k) b[8 + 4 * i + k] = std::byte(events[i][k]);
    channel->send(b);
  }
  void ping() { rtc::binary b(16); b[0] = std::byte(2); channel->send(b); }
};

void playing() {
  Worker w;
  w.job(1, toneJob());
  CHECK(w.next("loaded").json["id"] == 1);
  auto connect = [&](Page& page, const char* line) {
    CHECK(page.until([&] { return !page.offer.empty(); }));
    w.say({ { "do", "live" }, { "line", line }, { "offer", page.offer } });
    Message m;
    do m = w.next("live"); while (m.json["type"] == "live" && !m.json.contains("answer"));
    CHECK(m.json.value("line", "") == line);
    page.peer.setRemoteDescription(rtc::Description(m.json.value("answer", ""), "answer"));
    CHECK(page.until([&] { return page.open && page.packets > 10; }));
  };
  auto turn = [&](bool plays) { for (;;) { auto m = w.next("live").json; if (m["type"] == "gone") return false; if (m.contains("plays")) return m["plays"] == plays; } };
  Page page;
  connect(page, "first");
  CHECK(turn(true));
  auto is = [&](Page& p, double level) { return p.until([&] { return near(p.heard, level); }, 1000); };
  auto asked = Clock::now();
  page.keys(0, { { 0x90, 60, 64 } });
  CHECK(is(page, 64 / 127.0));
  std::printf("a key is heard after %.1f ms\n", std::chrono::duration<double, std::milli>(Clock::now() - asked).count());
  page.keys(0, { { 0x90, 60, 64 }, { 0xB0, 64, 127 }, { 0x80, 60, 0 } });  // what is known already changes nothing, and the pedal holds the note
  CHECK(!page.until([&] { return page.heard == 0; }, 100)), CHECK(is(page, 64 / 127.0));
  page.keys(3, { { 0xB0, 64, 0 } });
  CHECK(is(page, 0));
  page.keys(4, { { 0x90, 60, 127 } }), CHECK(is(page, 1));
  page.keys(7, { { 0xB0, 1, 0 } }), CHECK(is(page, 0));  // two are missing, and one was perhaps the release
  page.ping(), CHECK(page.until([&] { return page.pong != Clock::time_point {}; }));

  // Another job goes on without a break, and the recording waits until nobody plays.
  page.keys(8, { { 0x90, 60, 127 } }), CHECK(is(page, 1));
  w.job(2, toneJob({ { "48", { { 0, 0.5 } } } }));
  CHECK(is(page, 0.5));
  page.keys(9, { { 0x80, 60, 0 } });
  asked = Clock::now();
  CHECK(turn(false)), CHECK(Clock::now() - asked > std::chrono::milliseconds(2500));
  w.say({ { "do", "render" }, { "id", 2 }, { "from", 0 }, { "to", 144000 } });
  std::string sound;
  for (Message m; sound.size() < 144000 * 4 && (m = w.next("piece")).json["type"] == "piece";) sound += m.bytes.empty() ? std::string(m.json["frames"].get<size_t>() * 8, 0) : m.bytes;
  Plugin tone(tonePath(), kTone);
  Player p(toneJob({ { "48", { { 0, 0.5 } } } }), { &tone }, nullptr);
  auto s = all(p);
  CHECK(sound.size() >= 144000 * 4 && !std::memcmp(sound.data(), s.data(), 144000 * 4));
  page.keys(10, { { 0x90, 60, 127 } });           // comes first, also in the middle of a recording
  CHECK(turn(true)), CHECK(is(page, 0.5));

  // The last page to ask is the one that plays, and nothing sounds on for one that fell silent.
  Page other;
  connect(other, "second");
  CHECK(page.until([&] { return page.ended; }));
  other.keys(0, { { 0x90, 60, 127 } }), CHECK(is(other, 0.5));
  CHECK(other.until([&] { return other.heard == 0; }, 4000));
  std::printf("%u packets, and %u gaps\n", page.packets + other.packets, page.gaps + other.gaps);
  w.say({ { "do", "live" }, { "line", "second" } });
  CHECK(other.until([&] { return other.ended; }));
  // The end of the first line is told before or after the answer to the second. Then the second page played, and nobody does now.
  CHECK(turn(true) || turn(true)), CHECK(turn(false));
  w.say({ { "do", "render" }, { "id", 2 }, { "from", 48000 }, { "to", 57600 } });
  float x = 0;
  if (auto m = w.next("piece"); m.bytes.size() > 4) std::memcpy(&x, m.bytes.data(), 4);
  CHECK(near(x, 0.255));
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
  digests(), versions(), awake(), timing(), automation(), settings(), chain(), throughWorker(), playing();
  std::printf(failures ? "%d checks failed\n" : "all checks passed\n", failures);
  std::fflush(stdout);
  std::_Exit(failures ? 1 : 0);
}
