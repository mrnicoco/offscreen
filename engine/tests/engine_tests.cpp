// Measures the engine on small projects. Every check prints what was measured.
#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <random>
#include <set>
#include <sstream>
#include "engine.h"
#include "kit.h"
#include "live.h"
#include "midi.h"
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
    "patterns": [{"id": "beat", "beats": 4, "notes": [{"beat": 0, "pitch": 36}, {"beat": 0.3333333333, "pitch": 42, "velocity": 0.4}, {"beat": 1, "pitch": 38}, {"beat": 1.5, "pitch": 46}, {"beat": 2.25, "pitch": 42}, {"beat": 3, "pitch": 38}]},
      {"id": "line", "beats": 4, "notes": [{"beat": 0, "beats": 3.5, "pitch": "D2"}, {"beat": 3, "pitch": "A2"}],
       "controls": [{"id": "bend", "points": [[0, 0], [1, 2], [1.5, 0.5], [3, 0]]}, {"id": "cc11", "points": [[0, 0.6], [2, 1]]}, {"id": "cc64", "points": [[2, 1], [3.9, 0]]}]}],
    "tracks": [
      {"id": "kit", "level_db": -10, "source": {"type": "drums", "placements": [{"pattern": "beat", "beat": 2, "beats": 10, "fade_in_s": 1}, {"pattern": "beat", "beat": 13, "offset": 1, "gain_db": -6}]},
       "sends": [{"to": "hall", "level_db": -18}], "children": [
        {"id": "kick", "key": 36, "source": {"type": "tone", "hz": {"value": 48, "curve": [[0, 100], [0.08, 0]]}, "decay_s": 0.5}},
        {"id": "snare", "key": 38, "children": [{"id": "skin", "source": {"type": "tone", "hz": 190, "decay_s": 0.2}}, {"id": "wires", "start": 0.004, "level_db": {"value": -8, "modulators": [{"type": "envelope", "every_note": true, "decay_s": 0.2, "depth": 4}]}, "source": {"type": "noise", "decay_s": {"value": 0.2, "modulators": [{"type": "lfo", "rate_hz": 7, "depth": 0.05}]}}}]},
        {"id": "closed", "key": 42, "choke": "hats", "source": {"type": "noise", "decay_s": 0.06}, "inserts": [{"type": "highpass", "cutoff_hz": 7000}]},
        {"id": "open", "key": 46, "choke": "hats", "source": {"type": "noise", "decay_s": 1}, "inserts": [{"type": "highpass", "cutoff_hz": 7000}]}]},
      {"id": "bass", "level_db": -18, "source": {"type": "synth", "placements": [{"pattern": "line", "beat": 0, "beats": 7}, {"pattern": "line", "beat": 9, "offset": 1.5, "transpose": 5, "fade_out_s": 0.5}]}},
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
  solo["tracks"][3]["solo"] = true;
  Engine only(solo, ".");
  std::vector<std::vector<float>> heard(5);
  only.captureStems(&heard);
  take(only, 4);
  auto loudest = [](const std::vector<float>& x) { float m = 0; for (float v : x) m = std::max(m, std::abs(v)); return m; };
  float rest = std::max({ loudest(heard[0]), loudest(heard[1]), loudest(heard[2]) });
  check(rest == 0 && loudest(heard[3]) > 0.1 && loudest(heard[4]) > 0.001, "solo keeps the track and its reverb, and silences the rest (peak of the rest)", rest);

  // One track by itself is what it adds to the mix, wherever it begins, and a mute or another solo does not matter.
  double most = 0;
  auto names = e.stems();
  for (size_t i = 0; i < names.size(); ++i) {
    Engine one(p, ".", 0, nullptr, names[i]);
    auto alone = take(one, 12);
    for (size_t k = 0; k < alone[0].size(); ++k) most = std::max(most, double(std::abs(alone[0][k] - parts[i][2 * k])));
  }
  check(most < 1e-6, "a track alone is the same as in the mix (biggest difference)", most);
  auto other = p;
  other["tracks"][0]["solo"] = true, other["tracks"][3]["mute"] = true;
  Engine muted(other, ".", 0, nullptr, names[3]), late(p, ".", 3, nullptr, names[3]), whole(p, ".", 0, nullptr, names[3]);
  auto full = take(whole, 5);
  double hidden = difference(take(muted, 5), full);
  check(hidden < 1e-6, "a track alone is heard although it is muted (biggest difference)", hidden);
  Sound end = full;
  for (auto& c : end) c.erase(c.begin(), c.begin() + 3 * kRate);
  double jump = difference(take(late, 2), end);
  check(jump < 0.001, "a track alone can start in the middle (biggest difference)", jump);
  // A layer inside a track with clips, at every clip that is not muted. The delay of the limiter is made up for.
  auto clips = [](const char* list, bool deep) {
    Json t = parse(R"([{"id": "boom", "clips": [], "inserts": [{"type": "limiter"}], "children": [{"id": "body", "source": {"type": "tone", "hz": 200, "decay_s": 0.1}}, {"id": "air", "source": {"type": "noise"}}]}])");
    t[0]["clips"] = parse(list);
    Engine x(project(t, 3), ".", 0, nullptr, deep ? "boom/body" : "boom");
    return take(x, 3);
  };
  auto at = [](const Sound& x, double from, double to) { float m = 0; for (auto i = size_t(from * kRate); i < size_t(to * kRate); ++i) m = std::max(m, std::abs(x[0][i])); return m; };
  auto deep = clips(R"([{"id": "a", "start": 0.5}, {"id": "b", "start": 1.5}, {"id": "c", "start": 2.2, "mute": true}])", true);
  check(at(deep, 0, 0.499) == 0 && at(deep, 0.5, 0.52) > 0.1 && at(deep, 1.5, 1.52) > 0.1 && at(deep, 2.2, 2.3) < 0.001, "a layer alone plays at every clip (peak at the second)", at(deep, 1.5, 1.52));
  std::string message;
  try { Engine none(p, ".", 0, nullptr, "nobody"); } catch (const Error& x) { message = x.what(); }
  check(message.find("nobody") != std::string::npos, "a track that does not exist is explained", double(message.size()));
}

static Json with(Json p, Json patterns) { p["patterns"] = patterns; return p; }

static void patterns() {
  auto riff = parse(R"([{"id": "riff", "beats": 2, "notes": [{"beat": 0, "beats": 0.5, "pitch": 60}, {"beat": 0.6666666667, "beats": 5, "pitch": 64}]}])");
  auto track = [](const char* source) { return Json::array({ { { "id", "x" }, { "level_db", -12 }, { "source", parse(source) } } }); };
  auto placed = play(with(project(track(R"({"type": "synth", "placements": [{"pattern": "riff", "beat": 1, "beats": 3}, {"pattern": "riff", "beat": 5, "transpose": 2}]})")), riff), 4);
  auto written = play(project(track(R"({"type": "synth", "notes": [{"beat": 1, "beats": 0.5, "pitch": 60}, {"beat": 1.6666666667, "beats": 1.3333333333, "pitch": 64}, {"beat": 3, "beats": 0.5, "pitch": 60},
    {"beat": 3.6666666667, "beats": 0.3333333333, "pitch": 64}, {"beat": 5, "beats": 0.5, "pitch": 62}, {"beat": 5.6666666667, "beats": 1.3333333333, "pitch": 66}]})")), 4);
  check(difference(placed, written) < 1e-6 && peak(placed) > 0.1, "a pattern in several places plays the same as its notes written out (difference)", difference(placed, written));

  auto beat = parse(R"([{"id": "beat", "beats": 4, "notes": [{"beat": 0, "pitch": 36}, {"beat": 1.3, "pitch": 38}, {"beat": 2.5, "pitch": 36}]}])");
  auto kit = [&](const char* placements) {
    auto t = track(R"({"type": "drums"})");
    t[0]["source"]["placements"] = parse(placements);
    t[0]["children"] = Json::array({ starterPad(36), starterPad(38) });
    return play(with(project(t), beat), 4);
  };
  double d = difference(kit(R"([{"pattern": "beat", "beats": 7}])"), kit(R"([{"pattern": "beat", "beats": 1.4}, {"pattern": "beat", "beat": 1.4, "beats": 5.6, "offset": 1.4}])"));
  check(d < 1e-6, "cutting a drum clip in two changes nothing in the sound (biggest difference)", d);
  auto half = kit(R"([{"pattern": "beat", "layers": ["snare"]}])");
  check(peak(half, 0, 0.6) == 0 && peak(half, 0.65, 0.8) > 0.05, "a clip can leave out a pad (peak where the kick was)", peak(half, 0, 0.6));
  auto faded = kit(R"([{"pattern": "beat", "gain_db": -6.0206}])"), full = kit(R"([{"pattern": "beat"}])");
  check(std::abs(peak(full, 0, 0.4) / peak(faded, 0, 0.4) - 2) < 0.001, "the gain of a clip counts (ratio, 2 expected)", peak(full, 0, 0.4) / peak(faded, 0, 0.4));

  auto effect = [](const char* clips) { return play(project(Json::array({ { { "id", "x" }, { "clips", parse(clips) }, { "source", parse(R"({"type": "tone", "hz": {"value": 200, "curve": [[0, 0], [2, 600]]}, "decay_s": 3})") } } })), 4); };
  auto whole = effect(R"([{"id": "a", "start": 0.5}])"), late = effect(R"([{"id": "a", "start": 0, "offset": 0.7}])");
  Sound rest { std::vector<float>(whole[0].begin() + 57600 + 480, whole[0].end()), std::vector<float>(whole[1].begin() + 57600 + 480, whole[1].end()) };
  d = difference(rest, late, 480);
  check(d < 1e-4, "an effect cut at 0.7 s goes on from there, even at the start of the film (difference)", d);
  auto brief = effect(R"([{"id": "a", "start": 0.5, "length": 1, "fade_out_s": 0.2}])");
  check(peak(brief, 1.51) == 0 && std::abs(peak(brief, 1.39, 1.41) / peak(whole, 1.39, 1.41) - 0.52) < 0.04, "a clip fades out and ends at its length (gain halfway, about 0.5)", peak(brief, 1.39, 1.41) / peak(whole, 1.39, 1.41));
}

static void drums() {
  auto t = parse(R"([{"id": "kit", "source": {"type": "drums", "notes": [{"start": 0.2, "pitch": 46}, {"start": 0.5, "pitch": 42}, {"start": 1, "pitch": 36}, {"start": 1.5, "pitch": 36, "velocity": 0.4}, {"start": 3, "length": 0.2, "pitch": 50}]},
    "children": [{"id": "open", "key": 46, "choke": "h", "source": {"type": "noise", "decay_s": 5}}, {"id": "closed", "key": 42, "choke": "h", "source": {"type": "noise", "decay_s": 0.01}},
      {"id": "kick", "key": "C2", "source": {"type": "tone", "hz": {"value": 50, "modulators": [{"type": "envelope", "attack_s": 0, "decay_s": 0.1, "depth": 100}]}, "decay_s": 0.15}},
      {"id": "hum", "key": 50, "gated": true, "source": {"type": "tone", "hz": 300}}]}])");
  auto s = play(project(t), 4);
  check(peak(s, 0.45, 0.5) > 0.2 && peak(s, 0.6, 0.99) < 1e-3, "a closed hat cuts the open one (peak after the cut)", peak(s, 0.6, 0.99));
  double d = 0;
  for (size_t i = 0; i < 20000; ++i) d = std::max(d, double(std::abs(s[0][48000 + i] * 0.5f - s[0][72000 + i])));
  check(d < 1e-6, "every hit sounds the same, scaled by its velocity (biggest difference)", d);
  check(peak(s, 3.1, 3.19) > 0.5 && peak(s, 3.21) == 0, "a gated pad stops with its note (peak after it)", peak(s, 3.21));

  Studio studio(project(t), ".", 1);
  studio.set("kit/hum/source/hz", 0);
  auto quiet = Sound { std::vector<float>(192000), std::vector<float>(192000) };
  studio.render(quiet[0].data(), quiet[1].data(), 192000);
  check(peak(quiet, 3.05, 3.15) < 0.01, "a live change reaches all the hits of a pad (peak)", peak(quiet, 3.05, 3.15));
}

static void players() {
  auto synth = [](const char* extra) {
    auto t = parse(R"([{"id": "x", "source": {"type": "synth", "oscillators": [{"id": "o", "wave": "sine"}], "sustain": 1, "attack_s": 0, "release_s": 0.02, "notes": [{"beat": 1, "beats": 1, "pitch": 69}]}}])");
    t[0]["source"]["controls"] = parse(extra);
    return play(project(t), 4);
  };
  auto pitch = [](const Sound& s, double from) {
    int turns = 0;
    for (size_t i = size_t(from * kRate); i < size_t((from + 0.2) * kRate); ++i) turns += s[0][i] < 0 && s[0][i + 1] >= 0;
    return turns / 0.2;
  };
  double hz = pitch(synth(R"([{"id": "bend", "points": [[0, 12]]}])"), 0.7);
  check(std::abs(hz - 880) <= 5, "the pitch wheel bends a note (Hz, 880 expected)", hz);
  auto held = synth(R"([{"id": "cc64", "points": [[1.5, 1], [4, 0]]}])");
  check(peak(held, 1.8, 1.95) > 0.5 && peak(held, 2.1) < 1e-3, "the pedal holds a note until it goes up (peak while held)", peak(held, 1.8, 1.95));
  auto soft = synth(R"([{"id": "cc11", "points": [[0, 0.5]]}])");
  check(std::abs(gainToDb(float(peak(soft, 0.7, 0.9) / 0.8)) + 12.04) < 0.1, "expression at half is 12 dB softer (dB)", gainToDb(float(peak(soft, 0.7, 0.9) / 0.8)));
}

static void midi() {
  auto piece = fullPiece();
  piece["signatures"] = parse(R"([{"beat": 0, "beats": 6, "unit": 8}])");
  auto back = readMidi(writeMidi(piece, ".").data);
  auto fresh = newProject(back, "copy");
  auto before = Engine(piece, ".").melodies(), after = Engine(fresh, ".").melodies();
  double worst = before.size() == after.size() ? 0 : 1e9;
  for (size_t i = 0; worst < 1e9 && i < before.size(); ++i) {
    if (before[i].notes.size() != after[i].notes.size()) { worst = 1e9; break; }
    for (size_t k = 0; k < before[i].notes.size(); ++k) {
      auto &a = before[i].notes[k], &b = after[i].notes[k];
      worst = std::max({ worst, std::abs(a.start - b.start), std::abs(a.written - b.written), a.pitch == b.pitch ? 0 : 1e9 });
    }
  }
  check(worst < 0.0005, "notes survive a trip through a MIDI file (biggest shift in seconds)", worst);
  check(back.signatures == piece["signatures"] && back.tempo.size() == 2, "and so do the tempo changes and the time signature (tempo points)", double(back.tempo.size()));

  auto slow = parse(R"({"offscreen": 1, "length_seconds": 5, "tempo": [{"beat": 0, "bpm": 71}, {"beat": 5, "bpm": 133}], "tracks": [], "patterns": [{"id": "kit", "beats": 1}]})");
  auto added = Engine(addMidi(slow, back, "copy", 1.3, true), ".").melodies();
  worst = 0;
  for (size_t i = 0; i < added.size(); ++i)
    for (size_t k = 0; k < added[i].notes.size(); ++k) worst = std::max(worst, std::abs(added[i].notes[k].start - after[i].notes[k].start - 1.3));
  check(added.size() == after.size() && worst < 0.0005, "a file added with its own tempo keeps its timing (biggest shift in seconds)", worst);

  auto good = writeMidi(piece, ".").data;
  std::mt19937 random(7);
  int read = 0, refused = 0;
  for (int i = 0; i < 3000; ++i) {
    auto bad = good;
    if (i % 3 == 0) bad.resize(random() % bad.size());
    else for (unsigned k = 0; k <= random() % 4; ++k) bad[i % 3 == 1 ? random() % 60 : random() % bad.size()] = char(random());
    try { readMidi(bad), ++read; } catch (const Error&) { ++refused; }
  }
  check(read + refused == 3000 && refused > 500, "damaged MIDI files are read or refused, never a crash (refused, of 3000)", refused);
}

static void remote() {
  auto p = fullPiece();
  auto line = [](Json j) { return j.dump() + "\n"; };
  std::stringstream in, out;
  in << line({ { "do", "render" } }) << line({ { "do", "load" }, { "project", p } }) << line({ { "do", "render" }, { "frames", 48000 } })
     << line({ { "do", "check" }, { "project", project(Json::array({ { { "id", "x" }, { "pan", 7 } } })) } }) << "nonsense\n" << line({ { "do", "render" }, { "frames", 1000 } });
  live(in, out, 2);
  std::vector<Json> replies;
  std::vector<float> sound;
  auto size = [&] { uint32_t n = 0; for (int i = 0; i < 4; ++i) n |= uint32_t(uint8_t(out.get())) << (8 * i); return n; };
  while (out.peek() != EOF) {
    std::string text(size(), ' ');
    out.read(text.data(), std::streamsize(text.size()));
    replies.push_back(Json::parse(text));
    std::vector<float> part(size() / 4);
    out.read(reinterpret_cast<char*>(part.data()), std::streamsize(part.size() * 4));
    sound.insert(sound.end(), part.begin(), part.end());
  }
  auto expected = play(p, 49000.0 / kRate);
  double d = sound.size() == 98000 ? 0 : 1e9;
  for (size_t i = 0; i < 49000 && d < 1e9; ++i) d = std::max({ d, double(std::abs(sound[2 * i] - expected[0][i])), double(std::abs(sound[2 * i + 1] - expected[1][i])) });
  bool errors = replies.size() == 6 && replies[0].contains("error") && replies[3].contains("error") && replies[4].contains("error") && replies[5]["position"] > 1.02;
  check(errors && d == 0, "another program hears the same sound, and mistakes do not stop it (difference)", d);
}

static void loops() {
  // Two drum hits in a loop of a second, for four turns.
  auto drums = project(parse(R"([{"id": "kit", "source": {"type": "drums", "notes": [{"start": 0.2, "length": 0.1, "pitch": 36}, {"start": 1.25, "length": 0.1, "pitch": 36}, {"start": 1.75, "length": 0.1, "pitch": 36}]},
      "children": [{"id": "kick", "key": 36, "source": {"type": "tone", "hz": 200, "decay_s": 0.1}}]}])"), 9);
  Engine kit(drums, ".", 0);
  kit.loop(1, 2);
  auto hits = take(kit, 5);
  double unlike = 0;
  for (size_t i = size_t(1.1 * kRate); i < size_t(2 * kRate); ++i) for (size_t turn : { 1u, 2u, 3u }) unlike = std::max(unlike, double(std::abs(hits[0][i] - hits[0][i + turn * kRate])));
  check(peak(hits) > 0.5 && unlike < 1e-4, "drum pads play again in every turn of a loop (difference)", unlike);

  // A click on every beat at 120 bpm, through a reverb and a limiter that delays the sound.
  auto p = project(parse(R"([{"id": "hat", "source": {"type": "synth", "release_s": 0.01, "placements": [{"pattern": "beat", "beats": 64}]}},
      {"id": "wet", "children": [{"id": "hum", "source": {"type": "tone", "hz": 97}, "level_db": -30}], "inserts": [{"type": "limiter"}]}])"), 30, parse(R"({"inserts": [{"type": "limiter"}]})"));
  p["patterns"] = parse(R"([{"id": "beat", "beats": 1, "notes": [{"beat": 0, "beats": 0.1, "pitch": 80}]}])");
  auto starts = [](const Sound& s) {  // the moments where sound comes after silence
    std::vector<double> out;
    for (size_t i = 1000, quiet = 1e6; i < s[0].size(); ++i) {
      if (std::abs(s[0][i]) > 0.1f) { if (quiet > 4800) out.push_back(double(i) / kRate); quiet = 0; } else ++quiet;
    }
    return out;
  };
  Studio studio(p, ".", 1);
  studio.seek(1.9), studio.loop(2, 3.5);
  Sound s;
  for (auto& c : s) c.resize(size_t(8 * kRate));
  double backwards = 0;
  for (size_t i = 0; i < s[0].size(); i += 700) {
    double before = studio.position();
    studio.render(&s[0][i], &s[1][i], std::min<size_t>(700, s[0].size() - i));
    backwards += studio.position() < before;
  }
  auto all = starts(s);
  double worst = all.size() < 10 ? 1e9 : 0;
  for (size_t i = 1; i < all.size(); ++i) worst = std::max(worst, std::abs(all[i] - all[i - 1] - 0.5));
  check(worst < 0.0005 && backwards == 5, "a loop of 3 beats keeps the beat over every turn (biggest shift in seconds)", worst);
  check(studio.position() >= 2 && studio.position() < 3.5, "and stays inside its part (position)", studio.position());

  auto hum = project(Json::array({ tone(97), tone(131, -20, parse(R"([{"type": "limiter"}, {"type": "reverb", "mix": 0.3}])"), "b") }), 30);
  Engine e(hum, ".", 1.0);
  e.loop(1.02, 1.51);
  auto turning = biggestStep(take(e, 4)), straight = biggestStep(play(hum, 4, 512, 1.0));
  check(turning < 30 * straight, "a held sound makes no click when it goes back (a jump would give over 1000)", turning / straight);
  auto wet = project(parse(R"([{"id": "n", "source": {"type": "noise", "hold_s": 0.1, "decay_s": 0.01}, "inserts": [{"type": "reverb", "decay_s": 3, "mix": 1}]}])"), 9);
  Engine ring(wet, ".", 0);
  ring.loop(0, 1);
  auto rings = take(ring, 3.02);
  check(rmsDb(rings, 1, 1.015) > rmsDb(rings, 0.0, 0.015) + 10, "a reverb rings on into the next turn (dB)", rmsDb(rings, 1, 1.015));
}

static void pieces() {
  auto p = fullPiece();
  auto ask = [session = std::make_shared<Session>(1)](Json j, std::string& data) { return session->ask(j, "", data); };
  std::string data;
  auto kit = project(Json::array({ { { "id", "drums" }, { "source", { { "type", "drums" }, { "placements", Json::array({ { { "pattern", "a" } } }) } } }, { "sends", parse(R"([{"to": "room"}])") }, { "level_db", -6 }, { "children", Json::array({ starterPad(36), starterPad(42) }) } }, { { "id", "room" }, { "kind", "bus" } } }), 4);
  kit["patterns"] = parse(R"([{"id": "a", "beats": 4, "notes": [{"beat": 1, "pitch": 36}, {"beat": 2, "pitch": 42}]}])");
  auto pad = kit["tracks"][0]["children"][0]["id"].get<std::string>();
  ask({ { "do", "sound" }, { "project", kit }, { "at", "drums/" + pad }, { "velocity", 1 }, { "seconds", 0.5 } }, data);
  auto direct = kit;
  direct["patterns"][0]["notes"] = parse(R"([{"beat": 0, "pitch": 36, "velocity": 1, "beats": 1}])"), direct["tracks"][0].erase("sends");
  auto expected = play(direct, 0.5);
  double d = data.size() == 24000 * 8 ? 0 : 1e9;
  for (size_t i = 0; i < 24000 && d < 1e9; ++i) { float x; std::memcpy(&x, &data[8 * i], 4); d = std::max(d, double(std::abs(x - expected[0][i]))); }
  check(d < 1e-6, "one pad sounds as it does in its track (difference)", d);
  auto drawn = ask({ { "do", "waveform" }, { "project", kit }, { "at", "drums/" + pad } }, data)["peaks"];
  size_t first = 0;
  while (first < drawn.size() && drawn[first] == 0) ++first;
  check(first == 50 && drawn.size() < 200, "a waveform shows a pad where it is hit (first peak, 50 expected)", double(first));
  int fine = 0;
  std::function<void(const Json&, const std::string&)> every = [&](const Json& list, const std::string& at) {
    for (auto& t : list) {
      auto here = at + t["id"].get<std::string>();
      ask({ { "do", "sound" }, { "project", p }, { "at", here }, { "pitch", 60 }, { "seconds", 0.1 } }, data);
      ask({ { "do", "waveform" }, { "project", p }, { "at", here } }, data), ++fine;
      if (t.contains("children")) every(t["children"], here + "/");
    }
  };
  every(p["tracks"], "");
  check(fine > 5, "every layer of a full piece can be played and drawn by itself (layers)", fine);

  auto one = writeMidi(kit, ".", "", "a"), track = writeMidi(kit, ".", "drums");
  auto back = midiEdit(kit, readMidi(one.data), "a copy", { 1, false, "drums" });
  bool good = back.size() == 2 && back[0]["to"] == "patterns" && back[0]["item"]["notes"].size() == 2 && back[1]["to"] == "drums/source/placements" && back[1]["item"]["beat"] == 2.0;
  check(good && readMidi(track.data).patterns[0]["notes"].size() == 2, "a pattern goes out as MIDI and comes back onto a track (changes)", double(back.size()));
}

static void movers() {
  auto level = [](Json modulator) { return project(Json::array({ { { "id", "t" }, { "source", { { "type", "tone" }, { "hz", 1000 } } }, { "level_db", { { "value", -20 }, { "modulators", Json::array({ modulator }) } } } } }), 6); };
  auto db = [](const Sound& s, double at) { return rmsDb(s, at, at + 0.02); };
  auto p = level(parse(R"({"type": "lfo", "shape": "square", "every_beats": 2, "depth": 10})"));
  p["tempo"] = parse(R"([{"beat": 0, "bpm": 120}, {"beat": 4, "bpm": 60}])");
  auto s = play(p, 6);
  check(std::abs(db(s, 0.2) - db(s, 0.7) - 20) < 0.1 && std::abs(db(s, 2.5) - db(s, 3.5) - 20) < 0.1, "an LFO in beats slows down with the tempo (dB between its halves)", db(s, 2.5) - db(s, 3.5));
  p = level(parse(R"({"type": "lfo", "shape": "square", "every_frames": 12, "depth": 10, "fade_in_s": 4})"));
  s = play(p, 6);
  check(std::abs(db(s, 1.05) - db(s, 1.3) - 5.6) < 1 && std::abs(db(s, 5.05) - db(s, 5.3) - 20) < 0.1, "an LFO in frames, faded in (dB between its halves)", db(s, 5.05) - db(s, 5.3));
  p = level(parse(R"({"type": "signal", "signal": "motion", "depth": 10, "floor": 0.5, "smooth_ms": 0})"));
  p["signals"] = parse(R"([{"id": "motion", "rate": 1, "values": [0, 0, 1, 1, 0.75, 0.75, 0.75]}])");
  s = play(p, 6);
  check(std::abs(db(s, 0.5) - db(s, 2.5) + 10) < 0.1 && std::abs(db(s, 4.5) - db(s, 2.5) + 5) < 0.1, "a signal from the film moves a level (dB, 10 expected)", db(s, 2.5) - db(s, 0.5));
  p["tracks"][0]["level_db"]["modulators"][0]["bypass"] = true;
  s = play(p, 6);
  check(std::abs(db(s, 0.5) - db(s, 2.5)) < 0.01, "a modulator can be switched off (dB)", db(s, 2.5) - db(s, 0.5));
}

static void plugins() {
  namespace fs = std::filesystem;
  auto folder = (fs::temp_directory_path() / "offscreen-plugins-test").string();
  fs::remove_all(folder), fs::create_directories(folder + "/baked");
  auto p = project(parse(R"([{"id": "keys", "start": 1, "source": {"type": "plugin", "tail_s": 0.5, "midi": {"channel": 2},
      "plugins": [{"id": "piano", "plugin": "0123456789ABCDEF0123456789ABCDEF", "state": "plugins/a.vstpreset",
                   "parameters": {"7": 0.25, "48": {"value": 0.5, "modulators": [{"id": "wobble", "type": "lfo", "rate_hz": 2, "depth": 0.3}]}}},
                  {"id": "chorus", "plugin": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "bypass": true}],
      "notes": [{"beat": 0, "beats": 1, "pitch": "C4"}, {"beat": 1, "beats": 1, "pitch": 64.5, "velocity": 1}],
      "controls": [{"id": "bend", "points": [[0, 1]]}, {"id": "cc64", "points": [[0, 1], [3, 0]]}]}}])"), 6);
  auto bake = [&](const Json& from) { return Engine(from, folder).bakes().at(0); };
  auto b = bake(p);
  auto& job = b.job;
  check(b.path == "keys/source" && b.state == "missing" && job["chain"].size() == 1 && job["channel"] == 2 && job["notes"][1] == Json::array({ 0.5, 0.5, 1.0, 64.5, 1.0 }) && job["controls"]["bend"][0][1] == 0.75 && job["ends"] == 1.5,
        "a plugin layer asks for a bake with its notes, pedal and pitch wheel (seconds)", job["seconds"]);
  auto line = job["chain"][0]["parameters"]["48"];
  double worst = 0;
  size_t at = 0;
  for (double t = 0; t < 2; t += 0.01) {
    while (at + 2 < line.size() && line[at + 1][0] <= t) ++at;
    double t0 = line[at][0], v0 = line[at][1], t1 = line[at + 1][0], v1 = line[at + 1][1];
    worst = std::max(worst, std::abs(v0 + (v1 - v0) * (t - t0) / (t1 - t0) - (0.5 + 0.3 * std::sin(2 * kPi * 2 * t))));
  }
  check(worst < 0.002 && line.size() < 400, "an LFO moves a plugin parameter (largest error)", worst);

  auto moved = p;
  moved["tracks"][0]["start"] = 2, moved["tracks"][0]["level_db"] = -6, moved["tracks"][0]["inserts"] = parse(R"([{"type": "reverb"}])"), moved["length_seconds"] = 9;
  auto changed = p;
  changed["tracks"][0]["source"]["notes"][0]["pitch"] = 61;
  check(bake(moved).key == b.key && bake(changed).key != b.key, "moving or mixing a layer keeps its bake, and a new note asks for another", 0);
  check(peak(take(*std::make_unique<Engine>(p, folder), 3)) == 0, "a layer without a bake is silent (peak)", 0);

  auto sound = play(project(Json::array({ tone(330) })), 2);
  { WavWriter out(folder + "/baked/" + b.key + ".wav", true); out.write(sound[0].data(), sound[1].data(), sound[0].size()); out.close(); }
  std::ofstream(folder + "/baked/index.json") << Json { { "keys/source", b.key } };
  Engine ready(p, folder), old(changed, folder);
  auto heard = take(ready, 4), before = take(old, 4);
  for (auto& c : heard) c.erase(c.begin(), c.begin() + kRate);
  double d = difference(sound, heard);
  check(d < 1e-6 && ready.bakes()[0].state == "ready", "a bake plays at the place of its layer (difference)", d);
  check(old.bakes()[0].state == "old" && peak(before) > 0.1, "until a new bake arrives, the last one plays (peak)", peak(before));

  auto fresh = play(project(Json::array({ tone(550) })), 2);
  std::vector<float> piece(kRate);  // half a second, from 0.5 s on
  for (size_t i = 0; i < size_t(kRate / 2); ++i) for (size_t ch = 0; ch < 2; ++ch) piece[2 * i + ch] = fresh[ch][kRate / 2 + i];
  Session session(1);
  std::string none, bytes(reinterpret_cast<const char*>(piece.data()), piece.size() * 4);
  session.ask({ { "do", "load" }, { "project", p }, { "folder", folder } }, "", none);
  session.ask({ { "do", "piece" }, { "layer", "keys/source" }, { "from", kRate / 2 }, { "frames", kRate / 2 } }, bytes, none);
  std::string pieces;
  session.ask({ { "do", "render" }, { "frames", 4 * kRate } }, "", pieces);
  double inside = 0, outside = 0, jump = 0;
  for (size_t i = 0; i + 1 < size_t(2 * kRate); ++i) {
    float now[4];
    std::memcpy(now, &pieces[8 * (i + kRate)], 16);
    if (i > kRate / 2 + 300 && i < size_t(kRate - 300)) inside = std::max(inside, double(std::abs(now[0] - fresh[0][i])));
    else if (i < kRate / 2 || i > size_t(kRate)) outside = std::max(outside, double(std::abs(now[0] - sound[0][i])));
    jump = std::max(jump, double(std::abs(now[2] - now[0])));
  }
  check(inside < 1e-6 && outside < 1e-6 && jump < 0.1, "a piece is heard instead of the bake, without a click (difference)", std::max(inside, outside));
  session.ask({ { "do", "piece" }, { "layer", "keys/source" } }, "", none);

  Studio studio(p, folder, 1);
  studio.set("keys/source/piano/parameters/7", 0.9f);
  auto now = studio.engine().bakes()[0];
  check(now.state == "old" && now.job["chain"][0]["parameters"]["7"][0][1] == 0.9, "turning a knob of a plugin asks for another bake", 0);
  fs::remove_all(folder);
}

static Sound wear(const Json& p, double seconds, size_t block = 512, double from = 0, Workers* workers = nullptr, const std::string& alone = "") {
  Engine e(p, ".", from, workers, alone, true);
  return take(e, seconds, block);
}

static void headphones() {
  auto placed = [](Json place, double hz = 700) { auto t = tone(hz); for (auto& [name, value] : place.items()) t[name] = value; return t; };
  auto only = [](Json track) { return project(Json::array({ track }), 2); };
  auto ears = [](const Sound& s) { return std::pair(rmsDb({ s[0], s[0] }, 0.2, 1), rmsDb({ s[1], s[1] }, 0.2, 1)); };

  auto left = wear(only(placed({ { "azimuth_deg", 90 }, { "width_deg", 0 } }, 3000)), 1), right = wear(only(placed({ { "azimuth_deg", -90 }, { "width_deg", 0 } }, 3000)), 1);
  check(ears(left).first - ears(left).second > 8, "a sound on the left is louder in the left ear (dB)", ears(left).first - ears(left).second);
  double mirrored = difference(left, { right[1], right[0] });
  check(mirrored < 1e-6, "a sound on the right is its mirror image (difference)", mirrored);

  // A short noise reaches the far ear later: the moment when both ears agree best.
  auto noise = only({ { "id", "hiss" }, { "source", { { "type", "noise" }, { "colour", "pink" } } }, { "inserts", parse(R"([{"type": "width", "width": 0}, {"type": "lowpass", "cutoff_hz": 1200}])") }, { "azimuth_deg", 90 }, { "width_deg", 0 } });
  auto hiss = wear(noise, 1);
  int late = 0;
  double best = 0;
  for (int d = -60; d <= 60; ++d) {
    double sum = 0;
    for (size_t i = 10000; i < 40000; ++i) sum += double(hiss[0][i]) * hiss[1][size_t(int(i) + d)];
    if (sum > best) best = sum, late = d;
  }
  check(late > 25 && late < 45, "and reaches the right ear later (samples)", late);

  auto front = wear(only(placed({})), 1);
  double level = ears(front).first - rmsDb(play(only(placed({})), 1), 0.2, 1);
  check(std::abs(level) < 5 && std::abs(ears(front).first - ears(front).second) < 0.01, "without a place it comes from the front, about as loud as in stereo (dB)", level);
  double far = ears(front).first - ears(wear(only(placed({ { "distance_m", 4 } })), 1)).first;
  check(std::abs(far - 6.02) < 0.01, "twice the distance is 6 dB softer (dB)", far);
  double behind = difference(front, wear(only(placed({ { "azimuth_deg", 180 } })), 1)), above = difference(front, wear(only(placed({ { "elevation_deg", 90 } })), 1));
  check(std::min(behind, above) > 0.01, "behind and above sound different (difference)", std::min(behind, above));

  double jump = biggestStep(wear(only(placed({ { "azimuth_deg", parse(R"({"value": 0, "curve": [[0, 0], [1, 1080]]})") } }, 200)), 1)), still = biggestStep(wear(only(placed({ { "azimuth_deg", 90 } }, 200)), 1));
  check(jump < 2 * still, "three turns in a second make no click (against a still sound)", jump / still);
  Studio turning(only(placed({ { "azimuth_deg", 179 }, { "width_deg", 0 } })), ".", 1, "", 0, true);
  auto play1 = [&](double s) { Sound out; for (auto& c : out) c.resize(size_t(s * kRate)); turning.render(out[0].data(), out[1].data(), out[0].size()); return out; };
  auto before = play1(0.5);
  turning.set("tone/azimuth_deg", -179);
  auto across = play1(0.05);
  double loudest = peak(across) / peak(before, 0.2);
  check(loudest < 1.02, "a knob that passes the back takes the short way (loudest against before)", loudest);

  // Groups
  auto grouped = [&](Json group, Json track) { group["id"] = "all", group["kind"] = "group", group["children"] = Json::array({ track, tone(300, -12, Json::array(), "low") }); return only(group); };
  auto one = [&](Json group, Json track) { auto p = grouped(group, track); p["tracks"][0]["children"][1]["mute"] = true; return wear(p, 1); };
  double turned = difference(one({ { "azimuth_deg", 60 } }, placed({ { "azimuth_deg", 30 }, { "elevation_deg", 10 } })), wear(only(placed({ { "azimuth_deg", 90 }, { "elevation_deg", 10 } })), 1));
  check(turned < 1e-6, "a group turns its tracks with it (difference)", turned);
  double softer = difference(one({ { "distance_m", 4 }, { "level_db", -6 } }, placed({ { "distance_m", 3 } })), wear(only(placed({ { "distance_m", 6 }, { "level_db", -18 } })), 1));
  check(softer < 1e-6, "and its distance and level count for each of them (difference)", softer);
  auto whole = grouped({ { "azimuth_deg", 60 } }, tone(700));
  double together = difference(wear(whole, 1), wear(project(Json::array({ placed({ { "azimuth_deg", 60 } }), placed({ { "azimuth_deg", 60 }, { "id", "low" } }, 300) }), 2), 1));
  check(together < 1e-6, "a group without places inside is one sound (difference)", together);
  auto both = grouped({ { "azimuth_deg", 60 } }, placed({ { "azimuth_deg", 30 } }));
  double alone = difference(wear(both, 1, 512, 0, nullptr, "all/tone"), wear(only(placed({ { "azimuth_deg", 90 } })), 1));
  check(alone < 1e-6, "one track of a group is heard from its place (difference)", alone);
  both["tracks"][0]["children"][0]["solo"] = true;
  double solo = difference(wear(both, 1), wear(only(placed({ { "azimuth_deg", 90 } })), 1));
  check(solo < 1e-6, "a solo inside a group works (difference)", solo);
  double groupAlone = difference(wear(grouped({ { "azimuth_deg", 60 } }, placed({ { "azimuth_deg", 30 } })), 1, 512, 0, nullptr, "all"), wear(grouped({ { "azimuth_deg", 60 } }, placed({ { "azimuth_deg", 30 } })), 1));
  check(groupAlone < 1e-6, "a whole group is heard with its places (difference)", groupAlone);

  // The full piece, with everything that can move a place
  auto p = fullPiece();
  auto plain = play(p, 12);
  p["tracks"][0]["azimuth_deg"] = -40;
  p["tracks"][1]["azimuth_deg"] = parse(R"({"value": 100, "curve": [[0, 0], [6, 400, "smooth"], [12, 0]]})");
  p["tracks"][2]["azimuth_deg"] = parse(R"({"value": 0, "modulators": [{"type": "lfo", "rate_hz": 0.2, "depth": 180}]})");
  p["tracks"][2]["children"][0]["elevation_deg"] = parse(R"({"value": 20, "modulators": [{"type": "follow", "track": "boom", "depth": 40}]})");
  p["tracks"][2]["children"][1]["distance_m"] = parse(R"({"value": 1, "modulators": [{"type": "lfo", "shape": "drift", "rate_hz": 1, "depth": 0.5}]})");
  p["tracks"][4]["width_deg"] = 220;
  check(difference(plain, play(p, 12)) == 0, "the stereo mix does not change (biggest difference)", difference(plain, play(p, 12)));
  auto a = wear(p, 12);
  Workers four(4);
  double odd = std::max({ difference(a, wear(p, 12, 37)), difference(a, wear(p, 12, 4096, 0, &four)) });
  check(odd == 0 && peak(a) > 0.05, "blocks and cores do not matter on headphones (biggest difference)", odd);
  double worst = 0;
  for (double from : { 0.4, 3.123, 7.5, 9.9 }) worst = std::max(worst, difference(wear(p, 1.5, 512, from), a, size_t(std::llround(from * kRate))));
  check(worst < 0.001, "starting in the middle gives the same places (biggest difference)", worst);
  auto moving = only(placed({ { "azimuth_deg", parse(R"({"value": 0, "curve": [[0, 0], [2, 700]], "modulators": [{"type": "lfo", "rate_hz": 3, "depth": 20}]})") } }));
  moving["tracks"][0]["inserts"] = parse(R"([{"type": "limiter"}])");
  Studio looping(moving, ".", 1, "", 0, true);
  looping.loop(0.5, 1.25);
  Sound round;
  for (auto& c : round) c.resize(3 * kRate);
  looping.render(round[0].data(), round[1].data(), round[0].size());
  double again = 0;
  auto straight = wear(moving, 2);
  for (size_t i = size_t(0.6 * kRate); i < size_t(1.2 * kRate); ++i) for (size_t ch : { 0u, 1u }) again = std::max(again, double(std::abs(straight[ch][i] - round[ch][i + size_t(1.5 * kRate)])));
  check(again < 0.001, "a loop brings the sounds back to their places (biggest difference)", again);

  Session session(1);
  std::string none, bytes, more;
  auto song = only(tone(200));
  session.ask({ { "do", "load" }, { "project", song } }, "", none);
  session.ask({ { "do", "render" }, { "frames", kRate / 2 } }, "", bytes);
  session.ask({ { "do", "load" }, { "project", song }, { "listen", "headphones" } }, "", none);
  auto reply = session.ask({ { "do", "render" }, { "frames", kRate / 2 } }, "", more);
  bytes += more;
  Sound joined;
  for (size_t c = 0; c < 2; ++c) for (size_t i = 0; i < size_t(kRate); ++i) { float x; std::memcpy(&x, &bytes[8 * i + 4 * c], 4); joined[c].push_back(x); }
  double click = biggestStep(joined) / biggestStep(play(song, 1));
  check(click < 3 && std::abs(reply["position"].get<double>() - 1) < 1e-6, "headphones can be put on while it plays (against a steady sound)", click);

  Json many = Json::array();
  for (int i = 0; i < 40; ++i) { auto t = placed({ { "azimuth_deg", parse(R"({"value": 0, "modulators": [{"type": "lfo", "rate_hz": 0.3, "depth": 90}]})") } }, 100 + 20 * i); t["id"] = "t" + std::to_string(i), t["level_db"] = -40; many.push_back(t); }
  auto crowd = project(many, 10);
  auto time = [&](auto job) { auto start = std::chrono::steady_clock::now(); job(); return std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count(); };
  double more40 = time([&] { wear(crowd, 10); }) - time([&] { play(crowd, 10); });
  check(more40 < 5, "40 sounds that move around the head, 10 s on one core (seconds more than stereo)", more40);
}

// Recordings for a sampler: a sine wave of `hz`, falling by `fall` dB a second.
static void writeSine(const std::string& path, double hz, double seconds, float level = 0.5f, double fall = 0) {
  std::vector<float> x(size_t(seconds * kRate));
  for (size_t i = 0; i < x.size(); ++i) x[i] = level * float(std::sin(2 * kPi * hz * double(i) / kRate) * std::pow(10, -fall * double(i) / kRate / 20));
  WavWriter w(path, true);
  w.write(x.data(), x.data(), x.size()), w.close();
}
static double pitchIn(const Sound& s, double from, double to) {  // from the times where the wave crosses zero on its way up
  double first = 0, last = 0;
  int count = -1;
  for (auto i = size_t(from * kRate) + 1; i < size_t(to * kRate); ++i)
    if (s[0][i - 1] < 0 && s[0][i] >= 0) {
      last = double(i - 1) + s[0][i - 1] / double(s[0][i - 1] - s[0][i]);
      if (++count == 0) first = last;
    }
  return count > 0 ? count * kRate / (last - first) : 0;
}

static void samplers() {
  namespace fs = std::filesystem;
  auto folder = (fs::temp_directory_path() / "offscreen-sampler-test").string();
  fs::remove_all(folder), fs::create_directories(folder + "/film"), fs::create_directories(folder + "/library/test");
  writeSine(folder + "/film/a.wav", 440, 2), writeSine(folder + "/film/b.wav", 550, 2), writeSine(folder + "/film/c.wav", 660, 2), writeSine(folder + "/library/test/d.wav", 220, 2, 0.5f, 20);
  auto piece = [&](const char* source, double seconds = 4) {
    auto p = project(Json::array({ { { "id", "s" }, { "source", parse(source) } } }), seconds);
    p["tracks"][0]["source"]["type"] = "sampler";
    return p;
  };
  auto heard = [&](const Json& p, double seconds, double from = 0) { Engine e(p, folder + "/film", from); return take(e, seconds); };
  auto hz = [&](const Sound& s, double at) { return pitchIn(s, at, at + 0.1); };

  auto s = heard(piece(R"({"groups": [{"id": "g", "zones": [{"id": "a", "file": "a.wav", "root": "A4"}]}], "notes": [{"start": 0, "length": 0.5, "pitch": "A4", "velocity": 1}, {"start": 1, "length": 0.5, "pitch": "E5", "velocity": 0.5}]})"), 2);
  check(std::abs(hz(s, 0.2) - 440) < 0.01 && std::abs(hz(s, 1.2) - 659.255) < 0.02, "a sampler plays a recording at the pitch of the note (Hz, 659.255 expected)", hz(s, 1.2));
  check(std::abs(peak(s, 0.1, 0.4) - 0.5) < 0.001 && std::abs(peak(s, 1.1, 1.4) - 0.125) < 0.001 && peak(s, 0.9, 1) < 0.001, "and as loud as it was played (peak, 0.125 expected)", peak(s, 1.1, 1.4));

  auto many = piece(R"({"groups": [{"id": "g", "zones": [
    {"id": "low", "file": "a.wav", "root": "A4", "keys": ["A4", "A4"], "velocities": [0, 0.5]}, {"id": "loud", "file": "b.wav", "root": "A4", "keys": ["A4", "A4"], "velocities": [0.5, 1]},
    {"id": "r1", "file": "a.wav", "root": 72, "keys": [72, 72], "round": 1}, {"id": "r2", "file": "b.wav", "root": 72, "keys": [72, 72], "round": 2}, {"id": "r3", "file": "c.wav", "root": 72, "keys": [72, 72], "round": 3}]}],
    "notes": [{"start": 0, "length": 0.3, "pitch": 69, "velocity": 0.49}, {"start": 0.5, "length": 0.3, "pitch": 69, "velocity": 0.5}, {"start": 1, "length": 0.3, "pitch": 72}, {"start": 1.5, "length": 0.3, "pitch": 72}, {"start": 2, "length": 0.3, "pitch": 72}, {"start": 2.5, "length": 0.3, "pitch": 72}]})");
  s = heard(many, 3);
  check(std::abs(hz(s, 0.1) - 440) < 1 && std::abs(hz(s, 0.6) - 550) < 1, "the velocity chooses the recording (Hz, 550 expected)", hz(s, 0.6));
  check(std::abs(hz(s, 1.1) - 440) < 1 && std::abs(hz(s, 1.6) - 550) < 1 && std::abs(hz(s, 2.1) - 660) < 1 && std::abs(hz(s, 2.6) - 440) < 1, "takes play in turn (Hz of the third, 660 expected)", hz(s, 2.1));
  many["tracks"][0]["source"]["groups"][0]["rounds"] = "random";
  auto& more = many["tracks"][0]["source"]["notes"] = Json::array();
  for (int i = 0; i < 30; ++i) more.push_back({ { "start", 0.1 * i }, { "length", 0.08 }, { "pitch", 72 } });
  many["tracks"][0]["source"]["groups"][0]["release_s"] = 0.005;
  s = heard(many, 3);
  int repeats = 0;
  std::set<int> takes;
  for (int i = 0, last = 0; i < 30; ++i) { int now = int(std::lround(pitchIn(s, 0.1 * i + 0.01, 0.1 * i + 0.07) / 110)); repeats += now == last, takes.insert(now), last = now; }
  check(repeats == 0 && takes.size() == 3, "random takes never repeat (repeats in 30)", repeats);

  s = heard(piece(R"({"switch": "C0", "groups": [{"id": "long", "switch": "C0", "zones": [{"id": "a", "file": "a.wav", "root": 69}]}, {"id": "short", "switch": "D0", "zones": [{"id": "b", "file": "b.wav", "root": 69}]},
      {"id": "off", "play_on": "release", "held_decay_db": 12, "zones": [{"id": "c", "file": "c.wav", "root": 69, "end": 9600}]}],
    "notes": [{"start": 0, "length": 0.5, "pitch": 69, "velocity": 1}, {"start": 0.9, "length": 0.05, "pitch": "D0"}, {"start": 1.5, "length": 1, "pitch": 69, "velocity": 1}]})"), 4);
  check(std::abs(hz(s, 0.2) - 440) < 1 && std::abs(hz(s, 1.7) - 550) < 1, "a key switches to another articulation (Hz, 550 expected)", hz(s, 1.7));
  check(std::abs(peak(s, 2.65, 2.68) / 0.5 - 0.2512) < 0.02 && peak(s, 2.75, 3) < 1e-4, "letting go plays a sound of its own, softer after a long note (against 1, 0.251 expected)", peak(s, 2.65, 2.68) / 0.5);

  auto layers = piece(R"({"groups": [{"id": "g", "dynamics": "cc1", "velocity_amount": 0, "zones": [{"id": "p", "file": "a.wav", "root": 69, "velocities": [0, 0.6], "velocity_fades": [0, 0.2]}, {"id": "f", "file": "b.wav", "root": 69, "velocities": [0.4, 1], "velocity_fades": [0.2, 0]}]}],
    "controls": [{"id": "cc1", "points": [[0, 0], [1, 0.5], [2, 1]]}], "notes": [{"start": 0, "length": 1.8, "pitch": 69}]})");
  s = heard(layers, 2);
  check(std::abs(hz(s, 0.2) - 440) < 1 && std::abs(hz(s, 1.2) - 550) < 1 && std::abs(rmsDb(s, 0.2, 0.4) - rmsDb(s, 0.6, 0.8)) < 0.3, "a controller fades from soft to loud recordings (change in the middle in dB)", rmsDb(s, 0.6, 0.8) - rmsDb(s, 0.2, 0.4));

  // 440 Hz has a whole number of waves in 4800 samples, and the last case only fits because its loop fades over.
  for (auto& [loop, what] : std::vector<std::pair<const char*, const char*>> { { R"({"from": 24000, "to": 28800})", "a loop goes on without a click (sharpest bend against the plain wave)" },
         { R"({"from": 24000, "to": 28850, "crossfade": 4000})", "and a crossfade hides a loop that does not fit" }, { R"({"from": 24027, "to": 28828, "alternate": true})", "a loop can go back and forth, here from crest to crest" } }) {
    auto p = piece(R"({"groups": [{"id": "g", "zones": [{"id": "a", "file": "a.wav", "root": 68.3}]}], "notes": [{"start": 0, "length": 5, "pitch": 69}]})", 6);
    double plain = biggestStep([&] { auto x = heard(p, 1); for (auto& c : x) c.erase(c.begin(), c.begin() + 2000); return x; }());
    p["tracks"][0]["source"]["groups"][0]["zones"][0]["loop"] = parse(loop);
    auto x = heard(p, 4.9);
    for (auto& c : x) c.erase(c.begin(), c.begin() + 2000);
    check(biggestStep(x) < plain * 1.3 && peak(x, 4.5, 4.8) > 0.15, what, biggestStep(x) / plain);
  }
  auto tail = piece(R"({"groups": [{"id": "g", "release_s": 60, "zones": [{"id": "a", "file": "a.wav", "root": 69, "end": 48000, "loop": {"from": 24000, "to": 28800, "until_release": true}}]}], "notes": [{"start": 0, "length": 2, "pitch": 69}]})");
  s = heard(tail, 4);
  check(peak(s, 1.9, 2.3) > 0.2 && peak(s, 2.55, 4) < 1e-5, "a loop that ends with its note plays the rest of the file (peak after it)", peak(s, 2.55, 4));

  auto tied = piece(R"({"voicing": "legato", "glide_s": 0.05, "groups": [{"id": "first", "play_on": "first", "zones": [{"id": "a", "file": "a.wav", "root": 69}]}, {"id": "next", "play_on": "legato", "zones": [{"id": "b", "file": "b.wav", "root": 69}]}],
    "notes": [{"start": 0, "length": 0.5, "pitch": 69}, {"start": 0.5, "length": 0.5, "pitch": 71}, {"start": 1.5, "length": 0.4, "pitch": 69}]})");
  s = heard(tied, 2);
  check(std::abs(hz(s, 0.2) - 440) < 1 && std::abs(hz(s, 0.8) - 617.4) < 1 && std::abs(hz(s, 1.7) - 440) < 1, "tied notes play the legato recordings (Hz, 617.4 expected)", hz(s, 0.8));
  s = heard(piece(R"({"voices": 2, "groups": [{"id": "g", "one_shot": true, "choke": "x", "zones": [{"id": "a", "file": "a.wav", "root": 69, "keys": [69, 69]}]}, {"id": "h", "one_shot": true, "choke": "x", "zones": [{"id": "b", "file": "b.wav", "root": 70, "keys": [70, 70]}]}],
    "notes": [{"start": 0, "length": 0.1, "pitch": 69}, {"start": 0.5, "length": 0.1, "pitch": 70}]})"), 1);
  check(std::abs(hz(s, 0.3) - 440) < 1 && std::abs(hz(s, 0.6) - 550) < 0.5, "a one-shot plays on, until its choke group cuts it (Hz, 550 expected)", hz(s, 0.6));

  for (auto* mode : { "tone", "texture" }) {
    auto p = piece(R"({"groups": [{"id": "g", "speed": 0.5, "zones": [{"id": "a", "file": "a.wav", "root": 69}]}], "notes": [{"start": 0, "length": 3.5, "pitch": 76}]})");
    p["tracks"][0]["source"]["groups"][0]["mode"] = mode;
    s = heard(p, 4);
    double low = 1e9;
    for (double t = 0.2; t < 3.3; t += 0.02) low = std::min(low, rmsDb(s, t, t + 0.02));
    check(std::abs(hz(s, 3.2) - 659.3) < (mode[1] == 'o' ? 0.5 : 15) && (*mode == 't' && mode[1] == 'e' ? true : low > rmsDb(s, 0.2, 3.3) - 0.5), (std::string("at half the speed the pitch stays: ") + mode + " (Hz, 659.3 expected)").c_str(), hz(s, 3.2));
  }
  auto timed = piece(R"({"groups": [{"id": "g", "one_shot": true, "mode": "texture", "zones": [{"id": "a", "file": "a.wav", "root": 69, "beats": 6}]}], "notes": [{"start": 0, "length": 1, "pitch": 69}]})");
  s = heard(timed, 4);
  check(peak(s, 2.7, 2.9) > 0.1 && peak(s, 3.2, 4) < 1e-5, "a recording of 6 beats lasts 6 beats (peak after them)", peak(s, 3.2, 4));

  auto moving = piece(R"({"groups": [{"id": "g", "cutoff_hz": {"value": 50, "modulators": [{"type": "velocity", "depth": 1000}]}, "filter": "lowpass", "slope": 24, "pan": {"value": 0, "modulators": [{"type": "key", "depth": 1, "centre": 69}]},
      "pitch": {"value": 0, "modulators": [{"id": "vibrato", "type": "lfo", "every_note": true, "rate_hz": 5, "depth": {"value": 0, "modulators": [{"type": "control", "control": "cc1", "depth": 1}]}}]}, "zones": [{"id": "a", "file": "a.wav", "root": 69}]}],
    "controls": [{"id": "cc1", "points": [[0, 0], [4, 1]]}], "notes": [{"start": 0, "length": 0.5, "pitch": 69, "velocity": 0.1}, {"start": 1, "length": 0.5, "pitch": 69, "velocity": 1}, {"start": 2, "length": 1.5, "pitch": 57, "velocity": 1}]})");
  s = heard(moving, 4);
  double soft = rmsDb(s, 0.2, 0.4) + 40, loud = rmsDb(s, 1.2, 1.4);
  check(loud - soft > 10 && rmsDb(s, 2.2, 2.4) > -30 && *std::max_element(s[1].begin() + 110000, s[1].begin() + 120000) < 1e-6, "each note has its own filter and place (dB that the soft one loses)", loud - soft);
  double low = 1e9, high = 0;
  for (double t = 2.2; t < 3.3; t += 0.02) low = std::min(low, pitchIn(s, t, t + 0.02)), high = std::max(high, pitchIn(s, t, t + 0.02));
  check(std::abs(12 * std::log2(high / low) - 2) < 0.2, "the wheel brings a vibrato (semitones from low to high, 2 expected)", 12 * std::log2(high / low));

  // Everything together, from any moment on. The second one has a pitch that moves, which is calculated in another way.
  double worst = 0;
  for (int kind = 0; kind < 4; ++kind) {
    auto p = piece(R"({"voicing": "poly", "voices": 12, "groups": [
        {"id": "g", "rounds": "random", "release_s": 0.6, "filter": "lowpass", "cutoff_hz": 3000, "filter_octaves": 2, "pan": {"value": 0, "modulators": [{"type": "random", "depth": 0.5}]}, "zones": [
          {"id": "a", "file": "a.wav", "root": 69, "round": 1, "loop": {"from": 20000, "to": 31000, "crossfade": 3000, "until_release": true}}, {"id": "b", "file": "b.wav", "root": 69, "round": 2, "reverse": true, "loop": {"from": 20000, "to": 31000, "alternate": true}}]},
        {"id": "off", "play_on": "release", "level_db": -9, "zones": [{"id": "d", "file": "library/test/d.wav", "root": 57, "start": 2000, "end": 20000}]}, {"id": "pedal", "play_on": "pedal_down", "zones": [{"id": "c", "file": "c.wav", "end": 5000}]}]})", 12);
    auto& source = p["tracks"][0]["source"];
    source["controls"] = parse(R"([{"id": "cc64", "points": [[0, 0], [3, 1], [7, 0]]}, {"id": "cc7", "points": [[0, 0.8], [5, 0.6]]}])");
    for (int i = 0; i < 40; ++i) source["notes"].push_back({ { "start", 0.23 * i }, { "length", 0.2 + 0.1 * (i % 5) }, { "pitch", 50 + (i * 7) % 24 }, { "velocity", 0.3 + 0.02 * i } });
    if (kind == 1) source["groups"][0]["pitch"] = parse(R"({"value": 0, "modulators": [{"type": "lfo", "rate_hz": 3, "depth": 0.3}]})"), source["glide_s"] = 0.05;
    if (kind == 2) source["groups"][0]["mode"] = "texture", source["groups"][0]["scatter_ms"] = 30, source["groups"][1]["mode"] = "tone", source["groups"][1]["speed"] = 0.7;
    if (kind == 3) source["voicing"] = "legato", source["groups"][0]["mode"] = "tone", source["groups"][0]["speed"] = parse(R"({"value": 0.8, "modulators": [{"type": "lfo", "rate_hz": 1.3, "depth": 0.5}]})");
    auto whole = heard(p, 12);
    double off = 0;
    for (double from : { 1.7, 4.25, 6.9, 9.0 }) {
      auto part = heard(p, 1, from);
      for (int c = 0; c < 2; ++c) for (size_t i = 0; i < part[c].size(); ++i) off = std::max(off, double(std::abs(part[c][i] - whole[c][i + size_t(std::llround(from * kRate))])));
    }
    if (off > 2e-4) std::printf("      kind %d is off by %g\n", kind, off);
    worst = std::max(worst, off);
    if (peak(whole) < 0.1) worst = 1;
  }
  check(worst < 2e-4, "a sampler sounds the same from any moment on (biggest difference)", worst);

  Engine few(many, folder + "/film");
  check(few.files().size() == 3, "only the recordings that notes play are needed (3 of 5 zones)", double(few.files().size()));
  auto two = many;
  two["tracks"].push_back(two["tracks"][0]), two["tracks"][1]["id"] = "other", two["tracks"][1]["source"]["notes"] = parse(R"([{"start": 0, "length": 1, "pitch": 69, "velocity": 0.9}])");
  auto alone = Engine(two, folder + "/film", 0, nullptr, "other").files();
  check(alone == std::set<std::string> { "b.wav" } && Engine(two, folder + "/film").files().size() == 3, "a track that is heard alone needs none for the others (files)", double(alone.size()));
  Session session(1);
  std::string data;
  auto one = session.ask({ { "do", "files" }, { "project", many }, { "folder", folder + "/film" }, { "at", "s" }, { "pitch", 69 }, { "velocity", 0.9 } }, "", data)["files"];
  check(one == parse(R"(["b.wav"])"), "and one key needs its own (files)", double(one.size()));

  auto files = [&](const char* at) { return session.ask({ { "do", "files" }, { "project", many }, { "folder", folder + "/film" }, { "at", at }, { "pitch", 40 }, { "velocity", 0.1 } }, "", data)["files"]; };
  auto id = [&](size_t g) { return many["tracks"][0]["source"]["groups"][g]["id"].get<std::string>(); };
  auto last = many["tracks"][0]["source"]["groups"].back()["zones"].back();
  auto zone = files(("s/source/" + id(many["tracks"][0]["source"]["groups"].size() - 1) + "/" + last["id"].get<std::string>()).c_str());
  check(zone.size() == 1 && zone[0] == last["file"], "one recording can be heard by itself, whatever its keys (files)", double(zone.size()));

  auto refused = [&](const char* source, const char* expected) {
    try { heard(piece(source), 0.1); } catch (const Error& e) { if (std::strstr(e.what(), expected)) return 1; std::printf("      gave: %s\n", e.what()); return 0; }
    return 0;
  };
  int good = refused(R"({"groups": [{"id": "g", "zones": [{"id": "a", "file": "z.wav"}]}]})", "cannot open the recording z.wav") + refused(R"({"groups": [{"id": "g", "zones": [{"id": "a", "file": "a.wav", "keys": [60, 50]}]}]})", "from low to high")
    + refused(R"({"groups": [{"id": "g", "dynamics": "bend"}]})", "as the control") + refused(R"({"pitch": {"value": 0, "modulators": [{"type": "velocity"}]}})", "in a group of a sampler")
    + refused(R"({"groups": [{"id": "g", "pitch": {"value": 0, "modulators": [{"type": "lfo", "every_note": true, "rate_hz": {"value": 5, "curve": [[0, 0], [1, 3]]}}]}}]})", "not move during one") + refused(R"({"groups": [{"id": "pitch"}]})", "two items are called");
  check(good == 6, "mistakes in a sampler are explained (of 6)", good);

  auto heavy = piece(R"({"voices": 64, "groups": [{"id": "g", "filter": "lowpass", "cutoff_hz": 5000, "zones": [{"id": "a", "file": "a.wav", "root": 69, "loop": {"from": 24000, "to": 28800}}]}]})", 5);
  for (int i = 0; i < 64; ++i) heavy["tracks"][0]["source"]["notes"].push_back({ { "start", 0 }, { "length", 5 }, { "pitch", 40 + i } });
  auto began = std::chrono::steady_clock::now();
  heard(heavy, 5);
  std::printf("      64 voices with a filter: %.1f times faster than real time on one core\n", 5 / std::chrono::duration<double>(std::chrono::steady_clock::now() - began).count());
  fs::remove_all(folder);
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
    { "text instead of a number", [](Json& p) { p["tracks"][0]["level_db"] = "loud"; }, "expected a number" },
    { "a pattern that does not exist", [](Json& p) { p["tracks"][0]["source"] = parse(R"({"type": "synth", "placements": [{"pattern": "a"}]})"); }, "no pattern called \"a\"" },
    { "a pattern without a length", [](Json& p) { p["patterns"] = parse(R"([{"id": "a"}])"); }, "\"beats\", its length" },
    { "a pattern that repeats without end", [](Json& p) { p["patterns"] = parse(R"([{"id": "a", "beats": 1e-9}])"), p["tracks"][0]["source"] = parse(R"({"type": "synth", "placements": [{"pattern": "a", "beats": 4}]})"); }, "too many times" },
    { "a pad outside a drum track", [](Json& p) { p["tracks"][0]["key"] = 36; }, "makes a drum pad" },
    { "a clip that chooses an unknown pad", [](Json& p) { p["patterns"] = parse(R"([{"id": "a", "beats": 1}])"), p["tracks"][0]["source"] = parse(R"({"type": "drums", "placements": [{"pattern": "a", "layers": ["b"]}]})"), p["tracks"][0]["children"] = Json::array({ starterPad(36) }); }, "chooses the pad \"b\"" },
    { "an unknown controller", [](Json& p) { p["tracks"][0]["source"] = parse(R"({"type": "synth", "controls": [{"id": "cc120", "points": [[0, 1]]}]})"); }, "\"cc0\" to \"cc119\"" },
    { "a time signature of 4/5", [](Json& p) { p["signatures"] = parse(R"([{"beat": 0, "beats": 4, "unit": 5}])"); }, "For 7/8" },
    { "a plugin that follows a track", [](Json& p) { p["tracks"][0]["source"] = parse(R"({"type": "plugin", "plugins": [{"id": "a", "plugin": "0123456789ABCDEF0123456789ABCDEF", "parameters": {"1": {"value": 0, "modulators": [{"type": "follow"}]}}}]})"); }, "can't follow another track" },
    { "a plugin without its name", [](Json& p) { p["tracks"][0]["source"] = parse(R"({"type": "plugin", "plugins": [{"id": "a", "plugin": "Serum"}]})"); }, "32 letters" },
    { "a fade out without an end", [](Json& p) { p["tracks"][0]["clips"] = parse(R"([{"id": "a", "fade_out_s": 1}])"); }, "needs a \"length\"" },
    { "a place for a layer inside a track", [](Json& p) { p["tracks"][0]["children"] = Json::array({ tone(200) }), p["tracks"][0]["children"][0]["azimuth_deg"] = 90; }, "only a track, a group or a bus has a place" } };
  int good = 0;
  for (auto& c : cases) {
    auto p = project(Json::array({ tone(100) }));
    c.change(p);
    std::string message = "no error";
    try { Engine e(p, "."); } catch (const Error& e) { message = e.what(); }
    if (message.find(c.expected) != std::string::npos) ++good;
    else std::printf("      %s gave: %s\n", c.what, message.c_str());
  }
  check(good == int(std::size(cases)), "mistakes in a project are explained (of 20)", good);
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

int main(int argc, char** argv) {
  std::setvbuf(stdout, nullptr, _IOLBF, 1 << 12);
  std::pair<const char*, void (*)()> parts[] = {
    { "repeatability", repeatability }, { "jumping", jumping }, { "listening", listening }, { "cores", cores }, { "timing", timing }, { "modulation", modulation },
    { "effects", effects }, { "recordings", recordings }, { "editing", editing }, { "mixing", mixing }, { "patterns", patterns }, { "drums", drums },
    { "players", players }, { "midi", midi }, { "remote", remote }, { "loops", loops }, { "pieces", pieces }, { "movers", movers },
    { "samplers", samplers }, { "headphones", headphones }, { "plugins", plugins }, { "mistakes", mistakes }, { "abuse", abuse }, { "speed", speed }
 };
  for (auto& [name, part] : parts) if (argc < 2 || std::any_of(argv + 1, argv + argc, [n = name](auto* a) { return !std::strcmp(a, n); })) part();  // all, or those that are named
  std::printf(failures ? "%d checks failed\n" : "all checks passed\n", failures);
  return failures != 0;
}
