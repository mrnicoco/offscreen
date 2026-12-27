// Measures the engine on small projects. Every check prints what was measured.
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <random>
#include "engine.h"
#include "wav.h"

using namespace offscreen;
using Sound = std::array<std::vector<float>, 2>;

static int failures = 0;
static void check(bool good, const char* what, double measured) {
  std::printf("%s  %-78s %.6g\n", good ? "ok  " : "FAIL", what, measured);
  failures += !good;
}

static Json parse(const char* text) { return Json::parse(text); }
static Json project(Json tracks, double seconds = 4, Json master = Json::object()) {
  return { { "offscreen", 1 }, { "length_seconds", seconds }, { "master", master }, { "tracks", tracks } };
}
static Sound take(Engine& e, double seconds, size_t block = 512) {
  Sound s;
  auto n = size_t(std::llround(seconds * kRate));
  for (auto& c : s) c.resize(n);
  for (size_t i = 0; i < n; i += block) e.render(&s[0][i], &s[1][i], std::min(block, n - i));
  return s;
}
static Sound play(const Json& p, double seconds, size_t block = 512, double from = 0) { Engine e(p, ".", from); return take(e, seconds, block); }
static double peak(const Sound& s, double from = 0, double to = 1e9) {
  float p = 0;
  for (auto& c : s) for (size_t i = size_t(from * kRate); i < std::min(c.size(), size_t(to * kRate)); ++i) p = std::max(p, std::abs(c[i]));
  return p;
}
static double rmsDb(const Sound& s, double from, double to) {
  double sum = 0;
  size_t a = size_t(from * kRate), b = size_t(to * kRate);
  for (size_t i = a; i < b; ++i) sum += double(s[0][i]) * s[0][i];
  return 10 * std::log10(sum / double(b - a) + 1e-30);
}
static double difference(const Sound& a, const Sound& b, size_t shiftB = 0) {
  float d = 0;
  for (int c = 0; c < 2; ++c) for (size_t i = 0; i + shiftB < b[c].size() && i < a[c].size(); ++i) d = std::max(d, std::abs(a[c][i] - b[c][i + shiftB]));
  return d;
}
static double biggestStep(const Sound& s) {  // a click is a sudden bend, so this looks at the change of the slope
  float d = 0;
  for (auto& c : s) for (size_t i = 2; i < c.size(); ++i) d = std::max(d, std::abs(c[i] - 2 * c[i - 1] + c[i - 2]));
  return d;
}
static Json tone(double hz, double db = -12, Json inserts = Json::array(), const char* id = "tone") {
  return { { "id", id }, { "source", { { "type", "tone" }, { "hz", hz } } }, { "level_db", db }, { "inserts", inserts } };
}

// A piece that uses every kind of source, most effects, sends, clips and nested modulation.
static Json fullPiece() {
  return parse(R"({
    "offscreen": 1, "length_seconds": 12, "tempo": [{"beat": 0, "bpm": 96}, {"beat": 8, "bpm": 120}],
    "master": {"inserts": [{"type": "compressor", "threshold_db": -14, "ratio": 2}, {"type": "limiter"}]},
    "tracks": [
      {"id": "music", "kind": "group", "children": [
        {"id": "pad", "level_db": {"value": -14, "modulators": [{"id": "duck", "type": "follow", "track": "boom", "depth": -9}]},
         "source": {"type": "synth", "unison": 5, "attack_s": 0.8, "release_s": 1.5,
           "cutoff_hz": {"value": 900, "modulators": [{"id": "sweep", "type": "lfo", "shape": "drift", "rate_hz": {"value": 0.4, "modulators": [{"type": "lfo", "rate_hz": 0.13, "depth": 0.3}]}, "depth": 500}]},
           "notes": [{"beat": 0, "beats": 7, "pitch": "D3"}, {"beat": 0, "beats": 15, "pitch": "A3"}, {"beat": 8, "beats": 6, "pitch": "F3"}]},
         "sends": [{"to": "hall", "level_db": -8}]},
        {"id": "pulse", "level_db": -16, "source": {"type": "synth", "decay_s": 0.2, "sustain": 0, "filter_octaves": 4, "cutoff_hz": 300,
           "oscillators": [{"id": "bend", "wave": "sine", "semitones": 12}, {"id": "main", "wave": "sine", "fm": 3}],
           "notes": [{"beat": 1, "pitch": 50}, {"beat": 1.75, "pitch": 57}, {"beat": 4, "pitch": 62}, {"beat": 9, "pitch": 50}, {"beat": 12, "pitch": 53}]},
         "inserts": [{"type": "echo", "time_s": 0.31, "cross": 1}]}]},
      {"id": "boom", "clips": [{"id": "one", "start": 2}, {"id": "two", "start": 7.3, "layers": ["body"]}], "inserts": [{"type": "limiter", "ceiling_db": -6}],
       "sends": [{"to": "hall", "level_db": -14}],
       "children": [
         {"id": "body", "source": {"type": "tone", "hz": {"value": 45, "curve": [[0, 60], [0.15, 0, "smooth"]]}, "decay_s": 1.6}, "level_db": -4,
          "inserts": [{"type": "saturator", "drive_db": 9}, {"type": "compressor", "ratio": 6, "threshold_db": {"value": -22, "modulators": [{"id": "wobble", "type": "lfo", "rate_hz": 3, "depth": 10}]}}]},
         {"id": "air", "start": 0.05, "source": {"type": "noise", "colour": "pink", "decay_s": 0.9}, "level_db": -14,
          "inserts": [{"type": "lowpass", "slope": 24, "cutoff_hz": {"value": 300, "modulators": [{"type": "envelope", "decay_s": 0.5, "depth": 5000}]}}]}]},
      {"id": "hall", "kind": "bus", "level_db": -4, "inserts": [{"type": "reverb", "decay_s": 2.2}, {"type": "equaliser", "bands": [{"id": "mud", "hz": 300, "gain_db": -4}]}]}
    ]})");
}

static void repeatability() {
  auto p = fullPiece();
  auto a = play(p, 12);
  check(peak(a) > 0.05 && peak(a) < 1, "the full piece makes sound under the ceiling (peak)", peak(a));
  check(difference(a, play(p, 12)) == 0, "two renders are identical (biggest difference)", difference(a, play(p, 12)));
  double odd = std::max(difference(a, play(p, 12, 37)), difference(a, play(p, 12, 4096)));
  check(odd == 0, "the size of the blocks does not matter (biggest difference)", odd);
  double worst = 0;
  for (double from : { 0.4, 3.123, 7.5, 9.9 }) worst = std::max(worst, difference(play(p, 1.5, 512, from), a, size_t(std::llround(from * kRate))));
  check(worst < 0.001, "starting in the middle gives the same sound (biggest difference)", worst);
}

// Long notes, vibrato, moving LFO speeds and a recording: everything that has to be found again after a jump.
static void jumping() {
  auto file = (std::filesystem::temp_directory_path() / "offscreen-jump.wav").string();
  { std::vector<float> x; for (int i = 0; i < 48000 * 90; ++i) x.push_back(0.3f * float(std::sin(i * 0.05 + 3 * std::sin(i * 0.0001)))); WavWriter w(file, true); w.write(x.data(), x.data(), x.size()); w.close(); }
  auto p = project(parse(R"([
    {"id": "drone", "level_db": -20, "source": {"type": "synth", "unison": 5, "attack_s": 3, "sustain": 0.6, "decay_s": 20, "cutoff_hz": {"value": 900, "modulators": [{"type": "lfo", "rate_hz": 0.21, "depth": 400}]},
      "notes": [{"start": 0.7, "length": 85, "pitch": 38}, {"start": 30, "length": 60, "pitch": 45}, {"start": 58, "length": 1.7, "pitch": 50}]}},
    {"id": "strings", "level_db": -20, "source": {"type": "synth", "pitch": {"value": 0, "modulators": [{"type": "lfo", "rate_hz": {"value": 5, "curve": [[0, 0], [60, 1.5]]}, "depth": 0.3}]},
      "oscillators": [{"id": "bend", "wave": "sine"}, {"id": "main", "wave": "triangle", "fm": 1.2}], "notes": [{"start": 4, "length": 80, "pitch": 62}]}},
    {"id": "slide", "level_db": -20, "source": {"type": "synth", "glide_s": 0.8, "notes": [{"start": 20, "length": 40, "pitch": 50}, {"start": 59.8, "length": 9, "pitch": 57}]}},
    {"id": "tone", "level_db": -24, "source": {"type": "tone", "hz": {"value": 300, "modulators": [{"type": "lfo", "shape": "drift", "rate_hz": 2, "depth": 60}]}}},
    {"id": "tape", "level_db": -20, "source": {"type": "file", "speed": {"value": 1, "modulators": [{"type": "lfo", "rate_hz": 0.5, "depth": 0.02}]}}}])"), 90);
  p["tracks"][4]["source"]["file"] = file;
  Engine whole(p, ".");
  auto all = take(whole, 63);
  double worst = 0;
  for (double from : { 2.0, 31.0, 60.1 }) worst = std::max(worst, difference(play(p, 1.5, 512, from), all, size_t(std::llround(from * kRate))));
  check(worst < 0.002, "long notes, vibrato and tape continue in phase after a jump (biggest difference)", worst);
  std::filesystem::remove(file);
}

static void timing() {
  auto sfx = parse(R"([{"id": "x", "source": {"type": "noise", "decay_s": 0.5}, "pan": {"value": 0, "modulators": [{"type": "lfo", "rate_hz": 5, "depth": 0.5}]},
    "inserts": [{"type": "lowpass", "cutoff_hz": {"value": 200, "curve": [[0, 4000], [0.4, 0]]}}]}])");
  auto moved = sfx;
  moved[0]["start"] = 1.5;
  double d = difference(play(project(sfx), 1), play(project(moved), 3), size_t(1.5 * kRate));
  check(d == 0, "a moved effect takes its curves and LFOs along (biggest difference)", d);

  auto clips = parse(R"([{"id": "x", "clips": [{"id": "a", "start": 0}, {"id": "b", "start": 1.5}], "source": {"type": "noise", "decay_s": 0.1}}])");
  auto s = play(project(clips), 3);
  Sound second { std::vector<float>(s[0].begin() + 72000, s[0].end()), std::vector<float>(s[1].begin() + 72000, s[1].end()) };
  d = 0;
  for (size_t i = 0; i < 48000; ++i) d = std::max(d, double(std::abs(s[0][i] - second[0][i])));
  check(d == 0 && peak(second) > 0.1, "two clips of a sound are the same (biggest difference)", d);

  // The limiter looks 5 ms ahead. The dry track and the send must wait for it.
  auto plain = project(Json::array({ tone(100, -20) }));
  auto pair = project(Json::array({ tone(100, -20, parse(R"([{"type": "limiter", "ceiling_db": 0}])"), "a"), tone(100, -20, Json::array(), "b") }));
  auto one = play(plain, 1), two = play(pair, 1);
  d = 0;
  for (size_t i = 0; i < one[0].size(); ++i) d = std::max(d, double(std::abs(2 * one[0][i] - two[0][i])));
  check(d < 1e-6, "a delayed effect stays in line with the other tracks (biggest difference)", d);

  auto beats = parse(R"([{"id": "s", "source": {"type": "synth", "attack_s": 0, "notes": [{"beat": 5, "pitch": 69}]}}])");
  auto timed = project(beats);
  timed["tempo"] = parse(R"([{"beat": 0, "bpm": 120}, {"beat": 4, "bpm": 60}])");
  auto n = play(timed, 4);
  size_t first = 0;
  while (first < n[0].size() && std::abs(n[0][first]) < 1e-4) ++first;
  check(std::abs(double(first) / kRate - 3) < 0.001, "a note after a tempo change starts on time (3 s expected)", double(first) / kRate);
}

static void listening() {
  // The loud tone of `key` starts at 1 s and passes through a limiter, which delays it by 5 ms.
  auto t = parse(R"([{"id": "key", "start": 1, "source": {"type": "tone", "hz": 1000, "attack_s": 0}, "inserts": [{"type": "limiter"}]},
    {"id": "music", "source": {"type": "tone", "hz": 6000}, "inserts": [{"type": "compressor", "listen_to": "key", "threshold_db": -50, "ratio": 100, "attack_ms": 0.1}]}])");
  Engine e(project(t), ".");
  std::vector<std::vector<float>> parts(2);
  e.captureStems(&parts);
  take(e, 2);
  auto moment = [&](int part, bool rises) {
    for (size_t i = 47000; i < 60000; ++i) {
      float p = 0;
      for (size_t k = 0; k < 8; ++k) p = std::max(p, std::abs(parts[size_t(part)][2 * (i + k)]));
      if (rises ? p > 0.05f : p < 0.5f) return double(i) / 48;
    }
    return 0.0;
  };
  double late = moment(1, false) - moment(0, true);
  check(std::abs(late) < 0.7, "a side chain reacts when the other track sounds, limiter or not (ms late)", late);
}

static void cores() {
  auto p = fullPiece();
  for (int i = 0; i < 24; ++i) { auto t = tone(200 + 10 * i, -50, parse(R"([{"type": "compressor", "listen_to": "boom"}, {"type": "limiter"}])")); t["id"] = "extra" + std::to_string(i), t["sends"] = parse(R"([{"to": "hall"}])"); p["tracks"].push_back(t); }
  auto one = play(p, 9);
  double worst = 0;
  for (int threads : { 2, 4, 7 }) {
    Workers w(threads);
    Engine all(p, ".", 0, &w);
    worst = std::max(worst, difference(one, take(all, 9)));
  }
  check(worst == 0, "one core or several, the samples are identical (biggest difference)", worst);
}

static void modulation() {
  // Level is -20 dB plus an LFO of 6 dB, whose depth follows a curve.
  auto t = tone(1000, 0);
  t["level_db"] = parse(R"({"value": -20, "modulators": [{"id": "l", "type": "lfo", "rate_hz": 2, "depth": {"value": 0, "curve": [[0, 0], [1, 6]]}}]})");
  auto s = play(project(Json::array({ t })), 3);
  double top = rmsDb(s, 2.12, 2.13), low = rmsDb(s, 2.37, 2.38);
  check(std::abs(top + 17.01) < 0.1 && std::abs(low + 29.01) < 0.1, "a nested LFO reaches its full depth (dB from top to bottom, 12 expected)", top - low);

  auto duck = parse(R"([{"id": "music", "source": {"type": "tone", "hz": 440}, "level_db": {"value": -20, "modulators": [{"type": "follow", "track": "voice", "depth": -10, "attack_ms": 20, "release_ms": 100}]}},
    {"id": "voice", "start": 1, "source": {"type": "tone", "hz": 3000, "hold_s": 1, "decay_s": 0.01}, "level_db": -6}])");
  Engine e(project(duck), ".");
  std::vector<std::vector<float>> parts(2);
  e.captureStems(&parts);
  take(e, 4);
  Sound music;
  for (size_t i = 0; i < parts[0].size(); i += 2) music[0].push_back(parts[0][i]);
  double drop = rmsDb(music, 0.5, 0.9) - rmsDb(music, 1.5, 1.9), back = rmsDb(music, 0.5, 0.9) - rmsDb(music, 3.5, 3.9);
  check(std::abs(drop - 10) < 0.2 && std::abs(back) < 0.1, "music goes down under a voice and comes back (dB, 10 expected)", drop);
}

static void effects() {
  auto gain = [](double hz, const char* insert) {
    return rmsDb(play(project(Json::array({ tone(hz, -30, Json::array({ parse(insert) })) })), 2), 1, 2) - rmsDb(play(project(Json::array({ tone(hz, -30) })), 2), 1, 2);
  };
  double g = gain(1000, R"({"type": "lowpass", "cutoff_hz": 1000, "resonance": 0.29289})");
  check(std::abs(g + 3.01) < 0.1, "the low-pass filter is 3 dB down at its cutoff (dB)", g);
  g = gain(8000, R"({"type": "lowpass", "cutoff_hz": 1000, "slope": 24, "resonance": 0.29289})");
  check(g < -70, "and steep above it (dB, three octaves up)", g);
  g = gain(1000, R"({"type": "equaliser", "bands": [{"id": "a", "hz": 1000, "gain_db": 9, "q": 2}]})");
  check(std::abs(g - 9) < 0.05, "an equaliser band gives its gain (dB, 9 expected)", g);
  g = gain(60, R"({"type": "equaliser", "bands": [{"id": "a", "shape": "low_shelf", "hz": 1000, "gain_db": -6}]})");
  check(std::abs(g + 6) < 0.1, "a low shelf too (dB, -6 expected)", g);
  g = gain(12000, R"({"type": "equaliser", "bands": [{"id": "a", "shape": "high_shelf", "hz": 1000, "gain_db": 6}]})");
  check(std::abs(g - 6) < 0.1, "and a high shelf (dB, 6 expected)", g);
  auto comp = tone(1000, 0, parse(R"([{"type": "compressor", "threshold_db": -20, "ratio": 4, "knee_db": 0}])"));
  g = 20 * std::log10(peak(play(project(Json::array({ comp })), 2), 1, 2));
  check(std::abs(g + 15) < 0.2, "the compressor follows its ratio (dB, -15 expected)", g);

  auto noise = parse(R"([{"id": "n", "source": {"type": "noise", "decay_s": 3}, "level_db": 12}])");
  double over = peak(play(project(noise, 4, parse(R"({"inserts": [{"type": "limiter", "ceiling_db": -1}]})")), 4));
  check(over <= 0.891252, "the limiter holds its ceiling on loud noise (peak, 0.8913 at most)", over);

  auto burst = parse(R"([{"id": "n", "source": {"type": "noise", "hold_s": 0.02, "decay_s": 0.001}, "inserts": [{"type": "reverb", "decay_s": 2, "damping_hz": 20000, "low_cut_hz": 10}]}])");
  auto wet = play(project(burst), 3);
  double fall = rmsDb(wet, 0.4, 0.6) - rmsDb(wet, 1.4, 1.6);
  check(fall > 25 && fall < 36, "the reverb falls 60 dB in its decay time (dB per second, 30 expected)", fall);
  auto echo = parse(R"([{"id": "n", "source": {"type": "noise", "hold_s": 0.01, "decay_s": 0.001}, "inserts": [{"type": "echo", "time_s": 0.5, "feedback": 0.5, "dark_hz": 20000, "thin_hz": 10}]}])");
  auto e = play(project(echo), 3);
  g = rmsDb(e, 0.5, 0.52) - rmsDb(e, 1.0, 1.02);
  check(std::abs(g - 6.5) < 1.2 && peak(e, 0.1, 0.49) < 1e-4, "each echo is half as loud as the one before (dB, about 6)", g);
}

static void recordings() {
  auto file = (std::filesystem::temp_directory_path() / "offscreen-test.wav").string();
  // 44.1 kHz file, written by hand because the writer only makes 48 kHz.
  std::vector<float> l, r;
  for (int i = 0; i < 44100 * 2; ++i) l.push_back(float(0.5 * std::sin(2 * kPi * 1000 * i / 44100.0))), r.push_back(-l.back());
  { WavWriter w(file, true); w.write(l.data(), r.data(), l.size()); w.close(); }
  FILE* f = std::fopen(file.c_str(), "r+b");
  uint32_t rate = 44100;
  std::fseek(f, 24, SEEK_SET), std::fwrite(&rate, 4, 1, f), std::fclose(f);
  auto t = parse(R"([{"id": "f", "source": {"type": "file"}}])");
  t[0]["source"]["file"] = file;
  auto s = play(project(t), 1.5);
  double worst = 0;
  for (size_t i = 4800; i < s[0].size(); ++i) worst = std::max(worst, std::abs(s[0][i] - 0.5 * std::sin(2 * kPi * 1000 * double(i) / kRate)));
  check(worst < 5e-4, "a 44.1 kHz recording keeps its pitch and shape (biggest error)", worst);
  t[0]["source"]["speed"] = 2;
  auto fast = play(project(t), 1.5);
  check(peak(fast, 1.05) == 0 && peak(fast, 0, 0.9) > 0.45, "at double speed it ends in half the time (peak after the end)", peak(fast, 1.05));
  std::filesystem::remove(file);
}

static void editing() {
  auto p = project(Json::array({ tone(220, -12, parse(R"([{"type": "compressor", "threshold_db": -30}])"), "a"), tone(330, -18, Json::array(), "b") }), 20);
  Studio still(p, "."), live(p, ".");
  auto listen = [](Studio& s, double seconds) { Sound o; for (auto& c : o) c.resize(size_t(seconds * kRate)); s.render(o[0].data(), o[1].data(), o[0].size()); return o; };
  listen(still, 0.2), listen(live, 0.2);  // past the start of the tones
  double calm = biggestStep(listen(still, 3));
  Sound all;
  auto more = [&](double seconds) { auto s = listen(live, seconds); for (int c = 0; c < 2; ++c) all[c].insert(all[c].end(), s[c].begin(), s[c].end()); };
  more(0.5);
  live.set("a/level_db", -20), more(0.5);
  live.set("a/compressor/threshold_db", -40), more(0.5);
  auto edited = live.project();
  edited["tracks"][0]["inserts"].push_back(parse(R"({"type": "saturator", "drive_db": 6})"));
  live.replace(edited), more(0.5);
  edited["tracks"].push_back(tone(110, -20, Json::array(), "c"));
  live.replace(edited), more(0.5);
  live.seek(1.0), more(0.5);
  check(biggestStep(all) < calm * 1.6, "live edits make no click (sharpest bend against the unedited sound)", biggestStep(all) / calm);
  check(live.project()["tracks"][0]["level_db"] == -20, "a live change is kept in the project (dB, -20 expected)", live.project()["tracks"][0]["level_db"].get<double>());
  live.seek(5);
  double d = difference(listen(live, 1), play(live.project(), 1, 512, 5));
  auto after = listen(live, 0.5);
  check(difference(after, play(live.project(), 0.5, 512, 6)) < 1e-4 && d < 1, "what you hear while editing is what gets exported (biggest difference)", difference(after, play(live.project(), 0.5, 512, 6)));

  auto deep = fullPiece();
  Studio studio(deep, ".");
  studio.set("music/pad/source/cutoff_hz/sweep/rate_hz/lfo/depth", 0.1f);
  studio.set("music/pulse/source/main/fm", 5);
  studio.set("boom/body/compressor/threshold_db/wobble/rate_hz", 7);
  studio.set("hall/equaliser/mud/gain_db", -9);
  studio.set("music/pad/to-hall/level_db", -3);
  int wrong = 0;
  Engine again(studio.project(), ".");
  auto now = again.settings();
  for (auto& s : now) { Json copy = studio.project(); auto& j = settingAt(copy, s.path); if (!j.is_null() && (j.is_object() ? j.value("value", s.value) : j.get<float>()) != s.value) ++wrong; }
  check(wrong == 0 && now.size() > 100, "every setting can be reached by its address (number of settings)", double(now.size()));
}

static void mixing() {
  auto p = fullPiece();
  p["master"] = Json::object();
  Engine e(p, ".");
  std::vector<std::vector<float>> parts(e.stems().size());
  e.captureStems(&parts);
  auto s = take(e, 12);
  double d = 0;
  for (size_t i = 0; i < s[0].size(); ++i) { float sum = 0; for (auto& x : parts) sum += x[2 * i]; d = std::max(d, double(std::abs(sum - s[0][i]))); }
  check(d < 1e-6, "the separate tracks add up to the mix (biggest difference)", d);
  auto solo = fullPiece();
  solo["tracks"][1]["solo"] = true;
  Engine only(solo, ".");
  std::vector<std::vector<float>> heard(3);
  only.captureStems(&heard);
  take(only, 4);
  auto loudest = [](const std::vector<float>& x) { float m = 0; for (float v : x) m = std::max(m, std::abs(v)); return m; };
  check(loudest(heard[0]) == 0 && loudest(heard[1]) > 0.1 && loudest(heard[2]) > 0.001, "solo keeps the track and its reverb, and silences the rest (peak of the rest)", loudest(heard[0]));
}

static void mistakes() {
  struct { const char* what; std::function<void(Json&)> change; const char* expected; } cases[] = {
    { "an unknown setting", [](Json& p) { p["tracks"][0]["source"]["pitchh"] = 1; }, "\"pitchh\" is not known" },
    { "a value out of range", [](Json& p) { p["tracks"][0]["pan"] = 3; }, "outside -1 to 1" },
    { "an unknown effect", [](Json& p) { p["tracks"][0]["inserts"] = parse(R"([{"type": "flanger"}])"); }, "Choose one of: lowpass" },
    { "a send to nowhere", [](Json& p) { p["tracks"][0]["sends"] = parse(R"([{"to": "hal"}])"); }, "no track called \"hal\"" },
    { "a loop between sends", [](Json& p) { p["tracks"][0]["sends"] = parse(R"([{"to": "tone"}])"); }, "come back to itself" },
    { "two tracks that listen to each other", [](Json& p) { for (auto* x : { "a", "b" }) { auto t = tone(100, 0, Json::array(), x); t["level_db"] = parse(R"({"value": 0, "modulators": [{"type": "follow", "depth": -6}]})"); t["level_db"]["modulators"][0]["track"] = *x == 'a' ? "b" : "a"; p["tracks"].push_back(t); } }, "come back to itself" },
    { "two tracks with one name", [](Json& p) { p["tracks"].push_back(p["tracks"][0]); }, "two items are called" },
    { "a missing recording", [](Json& p) { p["tracks"][0]["source"] = parse(R"({"type": "file", "file": "no.wav"})"); }, "cannot open the recording" },
    { "text instead of a number", [](Json& p) { p["tracks"][0]["level_db"] = "loud"; }, "expected a number" } };
  int good = 0;
  for (auto& c : cases) {
    auto p = project(Json::array({ tone(100) }));
    c.change(p);
    std::string message = "no error";
    try { Engine e(p, "."); } catch (const Error& e) { message = e.what(); }
    if (message.find(c.expected) != std::string::npos) ++good;
    else std::printf("      %s gave: %s\n", c.what, message.c_str());
  }
  check(good == 9, "mistakes in a project are explained (of 9)", good);
}

// Sets everything to random values within the allowed range, and moves half of it with fast LFOs.
static void abuse() {
  std::mt19937 dice(5);
  auto random = [&](double a, double b) { return std::uniform_real_distribution<double>(a, b)(dice); };
  auto all = Engine::catalogue();
  double worst = 0;
  int silent = 0;
  for (auto& [type, settings] : all["effects"].items())
    for (int round = 0; round < 6; ++round) {
      Json insert { { "id", "x" }, { "type", type } };
      for (auto& [name, s] : settings.items()) {
        double low = s["low"], high = s["high"], v = random(low, high);
        if (name == "mix") v = 1;
        insert[name] = round % 2 ? Json(v) : Json { { "value", v }, { "modulators", Json::array({ { { "type", "lfo" }, { "shape", "steps" }, { "rate_hz", 40 }, { "depth", (high - low) / 2 } } }) } };
      }
      auto s = play(project(parse(R"([{"id": "n", "source": {"type": "noise"}}])"), 1, Json { { "inserts", Json::array({ insert }) } }), 1);
      double p = 0;
      for (auto& c : s) for (float x : c) p = std::isfinite(x) ? std::max(p, double(std::abs(x))) : 1e30;
      worst = std::max(worst, p);
      silent += p == 0;
      if (p > 5000) std::printf("      %s reached %g: %s\n", type.c_str(), p, insert.dump().c_str());
    }
  check(worst < 5000, "no effect breaks under extreme settings (loudest sample)", worst);
  (void) silent;
}

static void speed() {
  Json tracks = Json::array();
  for (int i = 0; i < 100; ++i) {
    auto t = tone(100 + i, -40, parse(R"([{"type": "compressor", "threshold_db": {"value": -30, "modulators": [{"type": "lfo", "depth": 6}]}}, {"type": "lowpass"}])"));
    t["id"] = "t" + std::to_string(i);
    tracks.push_back(t);
  }
  auto began = std::chrono::steady_clock::now();
  auto seconds = [&] { return std::chrono::duration<double>(std::chrono::steady_clock::now() - began).count(); };
  play(project(tracks, 10), 10);
  std::printf("      100 layers with a compressor, an LFO and a filter: %.1f times faster than real time on one core\n", 10 / seconds());
  Workers w;
  began = std::chrono::steady_clock::now();
  Engine all(project(tracks, 10), ".", 0, &w);
  take(all, 10);
  std::printf("      and %.1f times on %d\n", 10 / seconds(), w.threads());
}

int main() {
  std::setvbuf(stdout, nullptr, _IOLBF, 1 << 12);
  repeatability(), jumping(), listening(), cores(), timing(), modulation(), effects(), recordings(), editing(), mixing(), mistakes(), abuse(), speed();
  std::printf(failures ? "%d checks failed\n" : "all checks passed\n", failures);
  return failures != 0;
}
