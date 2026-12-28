#include "score.h"

namespace offscreen {
namespace {

constexpr double kTiny = 1e-9;             // left over from the conversion between beats and seconds
constexpr size_t kMostNotes = 1'000'000;  // of one layer

// They change nothing in the sound, but the note editor and MIDI files need them.
void checkSignatures(const Json& list) {
  double last = -1;
  for (auto& s : list) {
    only(s, "signatures", { "beat", "beats", "unit" });
    double beat = s.at("beat");
    int beats = s.at("beats"), unit = s.at("unit");
    if (beat < 0 || beat <= last || beats < 1 || beats > 255 || unit < 1 || unit > 64 || (unit & (unit - 1)))
      throw Error("signatures: go forward from beat 0. For 7/8, \"beats\" is 7 and \"unit\" is 8");
    last = beat;
  }
}

}  // namespace

bool isControl(const std::string& id) {
  if (id == "bend" || id == "pressure") return true;
  for (int i = 0; i < 120; ++i) if (id == "cc" + std::to_string(i)) return true;
  return false;
}

float pitchOf(const Json& j, const std::string& at) {
  if (j.is_number()) return j.get<float>();
  if (j.is_string()) {
    auto s = j.get<std::string>();
    size_t scale = std::string("C D EF G A B").find(s.empty() ? 'x' : char(std::toupper(s[0]))), i = 1;
    if (scale != std::string::npos && s[0] != ' ') {
      int pitch = int(scale);
      for (; i < s.size() && (s[i] == '#' || s[i] == 'b'); ++i) pitch += s[i] == '#' ? 1 : -1;
      size_t used = 0;
      try { int octave = std::stoi(s.substr(i), &used); if (i + used == s.size()) return float(pitch + 12 * (octave + 1)); } catch (const std::exception&) {}
    }
  }
  throw Error(at + ": a pitch is a number such as 60 or a name such as \"C4\"");
}

Shape shapeOf(const Json& j, const std::string& at) {
  Shape out;
  double db = j.value("gain_db", 0.0);
  out.fadeIn = j.value("fade_in_s", 0.0), out.fadeOut = j.value("fade_out_s", 0.0), out.gain = dbToGain(float(db));
  if (db < -120 || db > 24 || out.fadeIn < 0 || out.fadeOut < 0) throw Error(at + ": \"gain_db\" goes from -120 to 24, and a fade can't be below 0");
  return out;
}

Sequencer::Sequencer(const Json& project) : tempo_(project.value("tempo", Json())), length_(project.value("length_seconds", 0.0)) {
  checkSignatures(project.value("signatures", Json::array()));
  std::set<std::string> used;
  for (auto& p : project.value("patterns", Json::array())) {
    auto id = identity(p, "patterns", "", used), at = "pattern " + id;
    only(p, at, { "id", "name", "colour", "beats", "notes", "controls" });
    Pattern pattern { p.value("beats", 0.0), {}, movements(p.value("controls", Json::array()), at) };
    if (pattern.beats <= 0) throw Error(at + ": \"beats\", its length, must be above 0");
    int index = 0;
    for (auto& n : p.value("notes", Json::array())) pattern.keys.push_back(key(n, at + " note " + std::to_string(++index)));
    patterns_[id] = std::move(pattern);
  }
}

Sequencer::Key Sequencer::key(const Json& n, const std::string& at) {
  only(n, at, { "id", "beat", "beats", "pitch", "velocity" });
  Key k { n.value("beat", 0.0), n.value("beats", 1.0), 0, n.value("velocity", 0.8f) };
  if (k.beat < 0 || k.beats <= 0) throw Error(at + ": starts before beat 0, or has no length");
  if (!n.contains("pitch")) throw Error(at + ": \"pitch\" is missing");
  k.pitch = pitchOf(n["pitch"], at);
  return k;
}

// Movements of a player: "bend" in semitones, "pressure" and "cc0" to "cc119" from 0 to 1. A point is [beat, value].
std::vector<Sequencer::Movement> Sequencer::movements(const Json& list, const std::string& at) {
  std::vector<Movement> out;
  std::set<std::string> used;
  for (auto& c : list) {
    Movement m { identity(c, at + " controls", "", used), {} };
    auto where = at + " control " + m.id;
    only(c, where, { "id", "points" });
    if (!isControl(m.id)) throw Error(where + ": choose \"bend\", \"pressure\" or \"cc0\" to \"cc119\"");
    float low = m.id == "bend" ? -72.f : 0.f, high = m.id == "bend" ? 72.f : 1.f;
    for (auto& p : c.at("points")) {
      if (!p.is_array() || p.size() != 2 || !p[0].is_number() || !p[1].is_number()) throw Error(where + ": a point is [beat, value]");
      double beat = p[0];
      float value = p[1];
      if (beat < 0 || (!m.points.empty() && beat < m.points.back().first)) throw Error(where + ": the points go back in time");
      if (value < low || value > high) throw Error(where + (low < 0 ? ": a bend goes from -72 to 72 semitones" : ": a value goes from 0 to 1"));
      m.points.push_back({ beat, value });
    }
    if (!m.points.empty()) out.push_back(std::move(m));
  }
  return out;
}

void Sequencer::place(const Json& p, const std::string& at, double start, Score& score, std::vector<Key>& keys, std::vector<Movement>& all) const {
  only(p, at, { "id", "pattern", "beat", "beats", "offset", "transpose", "velocity", "gain_db", "fade_in_s", "fade_out_s", "layers", "mute" });
  auto name = p.value("pattern", "");
  auto found = patterns_.find(name);
  if (found == patterns_.end()) throw Error(at + ": there is no pattern called \"" + name + "\"");
  const auto& pattern = found->second;
  double from = p.value("beat", 0.0), beats = p.value("beats", pattern.beats), offset = p.value("offset", 0.0);
  if (from < 0 || beats <= 0 || offset < 0) throw Error(at + ": starts before its layer or its pattern, or has no length");
  float up = p.value("transpose", 0.f), louder = p.value("velocity", 1.f);
  if (louder < 0) throw Error(at + ": \"velocity\" multiplies the notes, so it can't be below 0");
  if (beats / pattern.beats * double(std::max<size_t>(1, pattern.keys.size())) > double(kMostNotes)) throw Error(at + ": repeats too many times");
  bool drums = dynamic_cast<const Drums*>(&score);
  Placed placed { shapeOf(p, at), p.value("layers", std::vector<std::string>()) };
  if (p.contains("layers") && !drums) throw Error(at + ": \"layers\" chooses drum pads, so it only works on a drum track");
  if (p.value("mute", false) || (p.contains("layers") && placed.layers.empty())) return;
  double first = tempo_.beats(start);
  placed.shape.start = tempo_.seconds(first + from) - start, placed.shape.end = tempo_.seconds(first + from + beats) - start;
  int index = int(score.placements.size());
  score.placements.push_back(std::move(placed));

  offset = std::fmod(offset, pattern.beats);
  for (int64_t turn = 0; double(turn) * pattern.beats - offset < beats - kTiny; ++turn) {
    double origin = double(turn) * pattern.beats - offset;  // beat 0 of the pattern, from the start of the placement
    double end = std::min(beats, origin + pattern.beats);
    for (auto& k : pattern.keys) {
      double on = origin + k.beat, off = std::min(on + k.beats, end);
      if (k.beat >= pattern.beats - kTiny || on >= end - kTiny) continue;
      if (on < -kTiny && (drums || off < 1e-6)) continue;  // a held note goes on after a cut, but a drum is not hit again
      on = std::max(on, 0.0);
      keys.push_back({ from + on, off - on, k.pitch + up, k.velocity * louder, index });
    }
    for (auto& m : pattern.movements) {
      auto to = std::find_if(all.begin(), all.end(), [&](auto& x) { return x.id == m.id; });
      if (to == all.end()) to = all.insert(to, { m.id, {} });
      const float* before = nullptr;
      for (auto& [beat, value] : m.points) {
        double when = origin + beat;
        if (when < 0) { before = &value; continue; }
        if (before && when > 0) to->points.push_back({ from, *before });
        before = nullptr;
        if (beat < pattern.beats - kTiny && when < end - kTiny) to->points.push_back({ from + when, value });
      }
      if (before) to->points.push_back({ from, *before });
    }
  }
}

void Sequencer::read(const Json& j, const std::string& at, double start, Score& score) const {
  auto midi = j.value("midi", Json::object());
  only(midi, at + " midi", { "channel", "program" });
  score.channel = midi.value("channel", score.channel), score.program = midi.value("program", -1);
  if (score.channel < 0 || score.channel > 16 || score.program < -1 || score.program > 127) throw Error(at + ": a MIDI channel goes from 1 to 16, and a program from 0 to 127");

  std::vector<Key> keys;
  auto moves = movements(j.value("controls", Json::array()), at);
  int index = 0;
  for (auto& n : j.value("notes", Json::array())) {  // placed in beats, or in seconds with "start" and "length"
    auto where = at + " note " + std::to_string(++index);
    if (n.is_object() && !n.contains("beat")) {
      only(n, where, { "id", "start", "length", "pitch", "velocity" });
      Note note { n.value("start", 0.0), n.value("length", 0.5), 0, n.value("velocity", 0.8f) };
      if (note.start < 0 || note.length <= 0) throw Error(where + ": starts before its layer, or has no length");
      if (!n.contains("pitch")) throw Error(where + ": \"pitch\" is missing");
      note.pitch = pitchOf(n["pitch"], where);
      score.notes.push_back(note);
    } else keys.push_back(key(n, where));
  }
  index = 0;
  for (auto& p : j.value("placements", Json::array())) place(p, at + " placement " + std::to_string(++index), start, score, keys, moves);
  if (keys.size() > kMostNotes) throw Error(at + ": holds too many notes");

  double first = tempo_.beats(start);
  auto seconds = [&](double beat) { return std::max(0.0, tempo_.seconds(first + beat) - start); };
  for (auto& k : keys) score.notes.push_back({ seconds(k.beat), seconds(k.beat + k.beats) - seconds(k.beat), k.pitch, k.velocity, 0, k.placement });
  for (auto& m : moves) {
    std::stable_sort(m.points.begin(), m.points.end(), [](auto& a, auto& b) { return a.first < b.first; });
    if (m.points.empty()) continue;
    score.controls.push_back({ m.id, {} });
    for (auto& [beat, value] : m.points) score.controls.back().points.push_back({ seconds(beat), value });
  }
  std::stable_sort(score.notes.begin(), score.notes.end(), [](const Note& a, const Note& b) { return a.start < b.start; });
  auto* pedal = score.control("cc64");
  for (auto& n : score.notes) {
    n.written = n.length;
    if (pedal) n.length = pedal->release(n.start + n.length, length_) - n.start;
    score.noteStarts.push_back(n.start);
  }
}

}  // namespace offscreen
