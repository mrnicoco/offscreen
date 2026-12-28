#include "midi.h"
#include <cstring>
#include <deque>
#include <set>
#include <sstream>
#include "kit.h"
#include "tempo.h"

namespace offscreen {
namespace {

constexpr int kTicksPerBeat = 960;

double rounded(double x, double steps) { return std::round(x * steps) / steps; }
double shortBeat(double beat) { return rounded(beat, 1e6); }
double fraction(int value) { return rounded(value / 127.0, 1e4); }

double bpmFrom(uint32_t us) {  // a file only holds whole microseconds per beat, so 140 comes back as 140.00014
  double bpm = rounded(6e7 / us, 100);
  return std::llround(6e7 / bpm) == us ? bpm : rounded(6e7 / us, 1e6);
}

struct Reader {
  const uint8_t *at, *end;
  uint8_t byte() {
    if (at >= end) throw Error("the file is damaged: it stops too early");
    return *at++;
  }
  uint32_t number(int bytes) {
    uint32_t n = 0;
    while (bytes--) n = n << 8 | byte();
    return n;
  }
  uint32_t length() {  // 7 bits per byte, and the top bit says that more follow
    uint32_t n = 0;
    for (int i = 0; i < 4; ++i) {
      uint8_t b = byte();
      n = n << 7 | (b & 127);
      if (b < 128) return n;
    }
    throw Error("the file is damaged: a length is too long");
  }
  Reader part(uint32_t size) {
    if (size > size_t(end - at)) throw Error("the file is damaged: it stops too early");
    Reader r { at, at + size };
    at += size;
    return r;
  }
};

std::string readable(Reader r) {  // names are often in an old encoding, which JSON refuses
  std::string raw(r.at, r.end), out;
  while (!raw.empty() && (raw.back() == '\0' || raw.back() == ' ')) raw.pop_back();
  try { return Json(raw).dump(), raw; } catch (const nlohmann::json::exception&) {}
  for (unsigned char c : raw) {
    if (c < 128) out += char(c);
    else out += char(0xC0 | c >> 6), out += char(0x80 | (c & 63));
  }
  return out;
}

std::string idFrom(const std::string& name, const std::string& fallback, std::set<std::string>& used) {
  std::string id;
  for (unsigned char c : name) {
    if (c < 128 && std::isalnum(c)) id += char(std::tolower(c));
    else if (!id.empty() && id.back() != '-') id += '-';
  }
  while (!id.empty() && id.back() == '-') id.pop_back();
  if (id.empty()) id = fallback;
  auto free = id;
  for (int n = 2; !used.insert(free).second; ++n) free = id + "-" + std::to_string(n);
  return free;
}

struct Channel {
  std::map<int, std::deque<size_t>> held;  // notes that wait for their end, per pitch
  Json notes = Json::array();
  std::map<std::string, Json> controls;
  int program = -1, chosen = -1;           // `chosen` is the parameter that the next values are for
  double bendRange = 2;
  bool changesProgram = false;

  void control(const std::string& id, double beat, double value) {
    auto& points = controls.try_emplace(id, Json::array()).first->second;
    if (!points.empty() && points.back()[0] == beat) { points.back()[1] = value; return; }
    if (points.empty() || points.back()[1] != value) points.push_back({ beat, value });
  }
};

// One pattern with all the notes, placed once, so that it can be used again elsewhere.
void addTrack(MidiFile& out, Channel& c, int number, const std::string& id, const std::string& name, double beats) {
  Json pattern { { "id", id }, { "name", name }, { "beats", beats }, { "notes", c.notes } };
  for (auto& [control, points] : c.controls) pattern["controls"].push_back({ { "id", control }, { "points", points } });
  out.patterns.push_back(pattern);

  Json track { { "id", id }, { "name", name }, { "level_db", -14 } };
  bool drums = number == 9;
  Json source { { "type", drums ? "drums" : "synth" } };
  if (!drums) source["cutoff_hz"] = 4000;
  source["midi"] = { { "channel", number + 1 } };
  if (c.program >= 0) source["midi"]["program"] = c.program;
  source["placements"] = Json::array({ { { "id", "1" }, { "pattern", id }, { "beat", 0 }, { "beats", beats } } });
  track["source"] = source;
  if (drums) {
    std::set<int> keys;
    for (auto& n : c.notes) keys.insert(n["pitch"].get<int>());
    for (int key : keys) track["children"].push_back(starterPad(key));
  }
  out.tracks.push_back(track);
}

void append(std::string& out, uint32_t n, int bytes) { while (bytes--) out += char(n >> (8 * bytes) & 255); }
void appendLength(std::string& out, uint32_t n) {
  for (int shift = 21; shift > 0; shift -= 7) if (n >> shift) out += char((n >> shift & 127) | 128);
  out += char(n & 127);
}

class TrackWriter {
 public:
  // Events at the same moment are written in the order of `rank`, then in the order in which they were added.
  void add(int64_t tick, int rank, std::string bytes) { events_.push_back({ std::max<int64_t>(0, tick), rank, std::move(bytes) }); }
  void meta(int64_t tick, int type, const std::string& data) {
    std::string bytes { char(0xFF), char(type) };
    appendLength(bytes, uint32_t(data.size()));
    add(tick, 0, bytes + data);
  }
  std::string chunk() {
    std::stable_sort(events_.begin(), events_.end(), [](auto& a, auto& b) { return std::tie(a.tick, a.rank) < std::tie(b.tick, b.rank); });
    std::string body;
    int64_t now = 0;
    for (auto& e : events_) appendLength(body, uint32_t(std::min<int64_t>(e.tick - now, 0x0FFFFFFF))), body += e.bytes, now = e.tick;
    body += std::string("\0\xFF\x2F\0", 4);
    std::string out = "MTrk";
    append(out, uint32_t(body.size()), 4);
    return out + body;
  }

 private:
  struct Event { int64_t tick; int rank; std::string bytes; };
  std::vector<Event> events_;
};

}  // namespace

MidiFile readMidi(const std::string& data) {
  auto* begin = reinterpret_cast<const uint8_t*>(data.data());
  Reader file { begin, begin + data.size() };
  if (data.size() < 14 || std::memcmp(data.data(), "MThd", 4)) throw Error("this is not a MIDI file");
  file.at += 4;
  auto header = file.part(file.number(4));
  auto format = header.number(2);
  header.number(2);  // the number of tracks, which is often wrong
  auto division = header.number(2);
  if (format > 1) throw Error("the file holds separate songs in one file (format 2), which is not supported");

  bool filmTime = division & 0x8000;  // ticks inside film frames instead of beats
  double perBeat = division;
  if (filmTime) {
    int fps = 256 - int(division >> 8);
    perBeat = (fps == 29 ? 30000 / 1001.0 : fps) * (division & 255) / 2;  // 120 beats per minute
  }
  if (perBeat <= 0) throw Error("the file is damaged: it has no unit of time");

  MidiFile out;
  std::map<double, double> tempo { { 0, 120 } };
  std::map<double, Json> signatures;
  std::set<std::string> used { "master" };
  out.patterns = out.tracks = Json::array();
  struct Found { Channel channel; int number; std::string name; };
  std::vector<Found> found;
  bool changesProgram = false;
  size_t unfinished = 0;
  for (int index = 1; file.end - file.at >= 8;) {
    bool isTrack = !std::memcmp(file.at, "MTrk", 4);
    file.at += 4;
    auto track = file.part(file.number(4));
    if (!isTrack) continue;
    std::map<int, Channel> channels;
    std::string name;
    uint8_t status = 0;
    int64_t tick = 0;
    double beat = 0;
    auto finish = [&](Channel& c, size_t note) {
      double from = c.notes[note]["beat"];
      c.notes[note]["beats"] = shortBeat(std::max(beat - from, 1 / perBeat));
      out.beats = std::max(out.beats, std::max(beat, from + 1 / perBeat));
    };
    while (track.at < track.end) {
      tick += track.length();
      beat = shortBeat(double(tick) / perBeat);
      uint8_t first = track.byte();
      if (first == 0xFF) {
        auto type = track.byte();
        auto text = track.part(track.length());
        auto size = text.end - text.at;
        if (type == 0x2F) break;
        if (type == 3 && name.empty()) name = readable(text);
        if (type == 0x51 && size == 3 && !filmTime) if (auto us = text.number(3)) tempo[beat] = bpmFrom(us);
        if (type == 0x58 && size >= 2) {
          int beats = text.byte(), unit = text.byte();
          if (beats > 0 && unit <= 6) signatures[beat] = { { "beat", beat }, { "beats", beats }, { "unit", 1 << unit } };
        }
        continue;
      }
      if (first == 0xF0 || first == 0xF7) { track.part(track.length()); continue; }
      if (first > 0xF0) throw Error("the file is damaged: it holds an event that is not allowed in a file");
      int a = first;
      if (first >= 128) status = first, a = track.byte();
      if (!status) throw Error("the file is damaged: a track starts in the middle of an event");
      int kind = status >> 4, b = kind == 0xC || kind == 0xD ? 0 : track.byte();
      if (a > 127 || b > 127) throw Error("the file is damaged: a value is too high");
      auto& c = channels[status & 15];
      if (kind == 9 && b > 0) {
        c.held[a].push_back(c.notes.size());
        c.notes.push_back({ { "beat", beat }, { "beats", 0 }, { "pitch", a }, { "velocity", fraction(b) } });
      } else if (kind == 8 || kind == 9) {
        auto& waiting = c.held[a];
        if (!waiting.empty()) finish(c, waiting.front()), waiting.pop_front();
      } else if (kind == 0xC) {
        c.changesProgram |= c.program >= 0 && c.program != a;
        if (c.program < 0) c.program = a;
      } else if (kind == 0xD) c.control("pressure", beat, fraction(a));
      else if (kind == 0xE) c.control("bend", beat, rounded(((b << 7 | a) - 8192) / 8192.0 * c.bendRange, 1e6));
      else if (kind == 0xB) {
        if (a == 101) c.chosen = b << 7 | (c.chosen & 127);
        else if (a == 100) c.chosen = (c.chosen & ~127) | b;
        else if (a == 98 || a == 99) c.chosen = -1;
        else if (a == 6) { if (c.chosen == 0) c.bendRange = b; }
        else if (a == 38) { if (c.chosen == 0) c.bendRange = std::floor(c.bendRange) + b / 100.0; }
        else if (a < 120) c.control("cc" + std::to_string(a), beat, fraction(b));
      }
    }
    for (auto& [number, c] : channels) {
      for (auto& [pitch, waiting] : c.held) for (auto note : waiting) finish(c, note), ++unfinished;
      if (c.notes.empty()) continue;
      changesProgram |= c.changesProgram;
      auto shown = name.empty() ? "Track " + std::to_string(index) : name;
      if (channels.size() > 1) shown += " channel " + std::to_string(number + 1);
      found.push_back({ std::move(c), number, shown });
    }
    ++index;
  }
  if (found.empty()) throw Error("the file holds no notes");
  for (auto& [beat, bpm] : tempo) out.tempo.push_back({ { "beat", beat }, { "bpm", bpm } });
  out.signatures = Json::array();
  for (auto& [beat, s] : signatures) out.signatures.push_back(s);
  double bar = out.signatures.empty() ? 4 : out.signatures[0]["beats"].get<double>() * 4 / out.signatures[0]["unit"].get<double>();
  out.beats = std::ceil(out.beats / bar - 1e-6) * bar;
  for (auto& f : found) addTrack(out, f.channel, f.number, idFrom(f.name, "track", used), f.name, out.beats);
  out.remarks.push_back("MIDI holds notes but no sound, so every track plays a simple synth or drum kit until you choose its sound");
  if (changesProgram) out.remarks.push_back("a track changes instrument on the way, and only its first instrument is kept");
  if (unfinished) out.remarks.push_back(std::to_string(unfinished) + " notes had no end, so they stop with their track");
  return out;
}

Json newProject(const MidiFile& midi, const std::string& name) {
  return { { "offscreen", 1 }, { "name", name }, { "length_seconds", rounded(Tempo(midi.tempo).seconds(midi.beats) + 2, 1e3) },
           { "tempo", midi.tempo }, { "signatures", midi.signatures }, { "patterns", midi.patterns },
           { "master", { { "inserts", { { { "type", "limiter" } } } } } }, { "tracks", midi.tracks } };
}

Json addMidi(Json project, const MidiFile& midi, const std::string& name, double seconds, bool ownTempo) {
  seconds = std::llround(seconds / kTickSeconds) * kTickSeconds;  // layers start on this grid
  Tempo here(project.value("tempo", Json())), there(midi.tempo);
  double first = here.beats(seconds);
  auto moved = [&](double beat) { return ownTempo ? here.beats(seconds + there.seconds(beat)) - first : beat; };
  Json patterns = midi.patterns, tracks = midi.tracks;
  if (ownTempo)
    for (auto& p : patterns) {
      for (auto& n : p["notes"]) {
        double from = n["beat"], to = from + n["beats"].get<double>();
        n["beat"] = moved(from), n["beats"] = moved(to) - moved(from);
      }
      if (p.contains("controls")) for (auto& c : p["controls"]) for (auto& point : c["points"]) point[0] = moved(point[0]);
      p["beats"] = moved(p["beats"]);
    }
  std::set<std::string> used;
  if (project.contains("patterns")) for (auto& p : project["patterns"]) used.insert(p.value("id", ""));
  for (size_t i = 0; i < patterns.size(); ++i) {  // each track has one pattern
    auto id = idFrom(patterns[i]["id"], "pattern", used);
    patterns[i]["id"] = id;
    auto& placement = tracks[i]["source"]["placements"][0];
    placement["pattern"] = id, placement["beats"] = patterns[i]["beats"];
    project["patterns"].push_back(patterns[i]);
  }
  used = { "master" };
  for (auto& t : project["tracks"]) used.insert(t.value("id", ""));
  project["tracks"].push_back({ { "id", idFrom(name, "midi", used) }, { "name", name }, { "kind", "group" }, { "start", seconds }, { "children", tracks } });
  double end = here.seconds(first + moved(midi.beats));
  if (project.value("length_seconds", 0.0) < end) project["length_seconds"] = rounded(end + 2, 1e3);
  return project;
}

// Everything that an import changes, as the operations of an edit.
Json midiEdit(const Json& project, const MidiFile& midi, const std::string& name, const MidiPlace& place) {
  Json ops = Json::array();
  auto changed = [&](const Json& to) {
    if (project.value("length_seconds", 0.0) < to.value("length_seconds", 0.0)) ops.push_back({ { "op", "set" }, { "at", "length_seconds" }, { "value", to["length_seconds"] } });
    size_t known = project.contains("patterns") ? project["patterns"].size() : 0;
    for (size_t i = known; i < to["patterns"].size(); ++i) ops.push_back({ { "op", "add" }, { "to", "patterns" }, { "item", to["patterns"][i] } });
  };
  auto size = [&](const char* list) { return project.contains(list) ? project[list].size() : 0; };
  if (place.track.empty()) {
    bool empty = size("tracks") + size("patterns") == 0;
    Json to = empty ? newProject(midi, name) : addMidi(project, midi, name, place.seconds, place.ownTempo);
    if (empty) for (auto* key : { "tempo", "signatures" }) ops.push_back({ { "op", "set" }, { "at", key }, { "value", to[key] } });
    changed(to);
    for (size_t i = size("tracks"); i < to["tracks"].size(); ++i) ops.push_back({ { "op", "add" }, { "to", "tracks" }, { "item", to["tracks"][i] } });
    return ops;
  }

  // One pattern with all the notes, placed on a track that exists.
  const Json* list = project.contains("tracks") ? &project["tracks"] : nullptr;
  const Json* track = nullptr;
  double start = 0;
  std::istringstream parts(place.track);
  for (std::string part; std::getline(parts, part, '/');) {
    track = nullptr;
    if (list) for (auto& t : *list) if (t.value("id", "") == part) track = &t;
    if (!track) throw Error("there is no track called \"" + place.track + "\"");
    start += track->value("start", 0.0), list = track->contains("children") ? &(*track)["children"] : nullptr;
  }
  auto type = track->value("source", Json::object()).value("type", "");
  if (type != "synth" && type != "sampler" && type != "drums" && type != "plugin") throw Error(place.track + " does not play notes");
  if (place.seconds < start) throw Error(place.track + ": the notes can't start before their track");
  Json to = addMidi(project, midi, name, place.seconds, place.ownTempo);
  std::set<std::string> used;
  if (project.contains("patterns")) for (auto& p : project["patterns"]) used.insert(p.value("id", ""));
  Json one { { "id", idFrom(name, "midi", used) }, { "name", name }, { "beats", 0.0 }, { "notes", Json::array() } };
  std::map<std::string, std::vector<Json>> controls;
  for (size_t i = project.contains("patterns") ? project["patterns"].size() : 0; i < to["patterns"].size(); ++i) {
    auto& p = to["patterns"][i];
    one["beats"] = std::max(one["beats"].get<double>(), p["beats"].get<double>());
    for (auto& n : p["notes"]) one["notes"].push_back(n);
    for (auto& c : p.value("controls", Json::array())) for (auto& point : c["points"]) controls[c["id"]].push_back(point);
  }
  if (one["notes"].empty()) throw Error("the file holds no notes");
  auto earlier = [](const Json& a, const Json& b) { return a[0].get<double>() < b[0].get<double>(); };
  for (auto& [id, points] : controls) std::stable_sort(points.begin(), points.end(), earlier), one["controls"].push_back({ { "id", id }, { "points", points } });
  std::stable_sort(one["notes"].begin(), one["notes"].end(), [](auto& a, auto& b) { return a["beat"].template get<double>() < b["beat"].template get<double>(); });
  to["patterns"] = project.value("patterns", Json::array()), to["patterns"].push_back(one);
  changed(to);
  Tempo tempo(project.value("tempo", Json()));
  std::set<std::string> names;
  for (auto& p : (*track)["source"].value("placements", Json::array())) names.insert(p.value("id", ""));
  double beat = rounded(tempo.beats(place.seconds) - tempo.beats(start), 1e6);
  ops.push_back({ { "op", "add" }, { "to", place.track + "/source/placements" }, { "item", { { "id", idFrom(name, "midi", names) }, { "pattern", one["id"] }, { "beat", beat } } } });
  return ops;
}

MidiOut writeMidi(const Json& whole, const std::string& folder, const std::string& onlyTrack, const std::string& pattern) {
  Json project = whole;
  if (!pattern.empty()) {               // the pattern once, on a track of its own
    auto& all = project["patterns"];
    auto it = std::find_if(all.begin(), all.end(), [&](auto& p) { return p.value("id", "") == pattern; });
    if (it == all.end()) throw Error("there is no pattern called \"" + pattern + "\"");
    bool drums = false;
    std::function<void(const Json&)> look = [&](const Json& list) {
      for (auto& t : list) {
        auto source = t.value("source", Json::object());
        for (auto& p : source.value("placements", Json::array())) drums |= p.value("pattern", "") == pattern && source.value("type", "") == "drums";
        look(t.value("children", Json::array()));
      }
    };
    look(project.value("tracks", Json::array()));
    project["tracks"] = Json::array({ { { "id", pattern }, { "name", it->value("name", pattern) }, { "source", { { "type", drums ? "drums" : "synth" }, { "placements", Json::array({ { { "pattern", pattern } } }) } } } } });
  }
  Engine engine(project, folder);
  Tempo tempo(project.value("tempo", Json()));
  auto tickAt = [&](double seconds) { return std::llround(tempo.beats(seconds) * kTicksPerBeat); };

  std::vector<std::string> chunks;
  TrackWriter first;
  first.meta(0, 3, project.value("name", "Offscreen"));
  for (auto& p : tempo.points()) {
    std::string us;
    append(us, uint32_t(std::clamp<long long>(std::llround(6e7 / p.bpm), 1, 0xFFFFFF)), 3);
    first.meta(std::llround(p.beat * kTicksPerBeat), 0x51, us);
  }
  for (auto& s : project.value("signatures", Json::array())) {
    int unit = 0;
    while (1 << unit < s["unit"].get<int>()) ++unit;
    first.meta(std::llround(s["beat"].get<double>() * kTicksPerBeat), 0x58, { char(s["beats"].get<int>()), char(unit), 24, 8 });
  }
  chunks.push_back(first.chunk());

  size_t between = 0, outside = 0, cut = 0;
  int next = 0;
  for (auto& m : engine.melodies()) {
    if (!onlyTrack.empty() && m.path != onlyTrack && m.path.rfind(onlyTrack + "/", 0) != 0) continue;
    TrackWriter track;
    int channel = m.channel - 1;
    if (channel < 0) {  // the tenth channel is for drums
      channel = next < 9 ? next : next + 1;
      next = (next + 1) % 15;
    }
    auto event = [&](int kind, int a, int b = -1) {
      std::string bytes { char(kind << 4 | channel), char(a) };
      if (b >= 0) bytes += char(b);
      return bytes;
    };
    track.meta(0, 3, m.name);
    if (m.program >= 0) track.add(0, 1, event(0xC, m.program));
    for (auto& c : m.controls) {
      bool bend = c.id == "bend", pressure = c.id == "pressure";
      float range = 2;
      if (bend) {
        for (auto& [time, value] : c.points) range = std::max(range, std::ceil(std::abs(value)));
        for (auto [a, b] : { std::pair { 101, 0 }, { 100, 0 }, { 6, int(range) }, { 38, 0 }, { 101, 127 }, { 100, 127 } }) track.add(0, 1, event(0xB, a, b));
      }
      for (auto& [time, value] : c.points) {
        int part = int(std::lround(value * 127));
        if (bend) {
          int whole = std::clamp(int(std::lround(value / range * 8192)) + 8192, 0, 16383);
          track.add(tickAt(time), 1, event(0xE, whole & 127, whole >> 7));
        } else track.add(tickAt(time), 1, pressure ? event(0xD, part) : event(0xB, std::stoi(c.id.substr(2)), part));
      }
    }
    struct Key { int64_t from, to; int velocity; };
    std::map<int, std::vector<Key>> keys;
    for (auto& n : m.notes) {
      int pitch = int(std::lround(n.pitch));
      between += std::abs(n.pitch - float(pitch)) > 0.001f;
      if (pitch < 0 || pitch > 127) { ++outside; continue; }
      Key key { tickAt(n.start), 0, std::clamp(int(std::lround(n.velocity * 127)), 1, 127) };
      key.to = std::max(key.from + 1, int64_t(tickAt(n.start + n.written)));
      auto& same = keys[pitch];
      if (!same.empty() && same.back().to > key.from) {  // MIDI can't tell which of two equal notes ends
        ++cut;
        if (same.back().from == key.from) { same.back().to = std::max(same.back().to, key.to); continue; }
        same.back().to = key.from;
      }
      same.push_back(key);
    }
    for (auto& [pitch, same] : keys)
      for (auto& k : same) track.add(k.from, 2, event(9, pitch, k.velocity)), track.add(k.to, 0, event(8, pitch, 64));
    chunks.push_back(track.chunk());
  }
  if (chunks.size() < 2) throw Error("there are no notes to export: only synths that are heard have notes");
  if (chunks.size() > 0xFFFF) throw Error("a MIDI file can't hold that many tracks");

  std::string all = "MThd";
  append(all, 6, 4), append(all, 1, 2), append(all, uint32_t(chunks.size()), 2), append(all, kTicksPerBeat, 2);
  for (auto& c : chunks) all += c;

  std::vector<std::string> remarks { std::to_string(chunks.size() - 1) + " tracks written, without their sound" };
  if (between) remarks.push_back(std::to_string(between) + " notes lie between two keys and were moved to the nearest one");
  if (outside) remarks.push_back(std::to_string(outside) + " notes are too low or too high for MIDI and were left out");
  if (cut) remarks.push_back(std::to_string(cut) + " notes overlap another one of the same pitch, so the earlier one was shortened");
  return { all, remarks };
}

}  // namespace offscreen
