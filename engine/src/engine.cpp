#include "engine.h"
#include <mutex>
#include <set>
#include "wav.h"
#if defined(__SSE2__) || defined(_M_X64)
#include <immintrin.h>
#endif

namespace offscreen {
namespace {

struct FastSmallNumbers {  // very quiet tails would otherwise slow the processor down
#if defined(__SSE2__) || defined(_M_X64)
  unsigned old = _mm_getcsr();
  FastSmallNumbers() { _mm_setcsr(old | 0x8040); }
  ~FastSmallNumbers() { _mm_setcsr(old); }
#endif
};

std::shared_ptr<const Recording> recording(const std::string& path) {  // shared, so an edit does not read the file again
  static std::mutex lock;
  static std::map<std::string, std::weak_ptr<const Recording>> known;
  std::lock_guard guard(lock);
  if (auto r = known[path].lock()) return r;
  auto r = readWav(path);
  known[path] = r;
  return r;
}

template <class T> T choose(const std::string& at, const std::string& name, const std::vector<std::pair<std::string, T>>& options) {
  std::string all;
  for (auto& [key, value] : options) {
    if (key == name) return value;
    all += (all.empty() ? "" : ", ") + key;
  }
  throw Error(at + ": \"" + name + "\" is not known. Choose one of: " + all);
}

const std::vector<std::pair<std::string, Wave>> kWaves { { "sine", Wave::sine }, { "triangle", Wave::triangle }, { "saw", Wave::saw }, { "square", Wave::square } };
const std::vector<std::pair<std::string, Lfo::Shape>> kLfoShapes { { "sine", Lfo::sine }, { "triangle", Lfo::triangle }, { "saw", Lfo::saw },
  { "square", Lfo::square }, { "steps", Lfo::steps }, { "drift", Lfo::drift } };
const std::vector<std::pair<std::string, Equaliser::Band::Shape>> kBandShapes { { "bell", Equaliser::Band::bell },
  { "low_shelf", Equaliser::Band::lowShelf }, { "high_shelf", Equaliser::Band::highShelf } };

template <class T> std::function<std::unique_ptr<Effect>()> make() { return [] { return std::make_unique<T>(); }; }
template <Filter::Mode mode> std::function<std::unique_ptr<Effect>()> makeFilter() {
  return [] { auto f = std::make_unique<Filter>(); f->mode = mode; return f; };
}
const std::vector<std::pair<std::string, std::function<std::unique_ptr<Effect>()>>> kEffects {
  { "lowpass", makeFilter<Filter::low>() }, { "highpass", makeFilter<Filter::high>() }, { "bandpass", makeFilter<Filter::band>() },
  { "equaliser", make<Equaliser>() }, { "compressor", make<Compressor>() }, { "limiter", make<Limiter>() }, { "saturator", make<Saturator>() },
  { "echo", make<Echo>() }, { "reverb", make<Reverb>() }, { "width", make<Width>() } };

Json standardOscillators() { return Json::array({ Json { { "id", "main" }, { "wave", "saw" } } }); }

float pitchOf(const Json& j, const std::string& at) {  // 60, or a name such as "C4" or "F#3" or "Bb2"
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

}  // namespace

class Tempo {
 public:
  explicit Tempo(const Json& project) {
    points_.push_back({ 0, 0, 120 });
    if (!project.contains("tempo")) return;
    bool first = true;
    for (auto& p : project["tempo"]) {
      double beat = p.value("beat", 0.0), bpm = p.value("bpm", 120.0);
      if (bpm <= 0 || (first ? beat != 0 : beat <= points_.back().beat)) throw Error("tempo: start at beat 0, then go forward, with a bpm above 0");
      if (first) points_.back().bpm = bpm;
      else points_.push_back({ beat, seconds(beat), bpm });
      first = false;
    }
  }
  double seconds(double beat) const {
    size_t i = points_.size() - 1;
    while (i > 0 && points_[i].beat > beat) --i;
    return points_[i].time + (beat - points_[i].beat) * 60 / points_[i].bpm;
  }
  double beats(double time) const {
    size_t i = points_.size() - 1;
    while (i > 0 && points_[i].time > time) --i;
    return points_[i].beat + (time - points_[i].time) * points_[i].bpm / 60;
  }

 private:
  struct Point { double beat, time, bpm; };
  std::vector<Point> points_;
};

// Turns the project file into nodes, and refuses anything it does not understand.
class Builder {
 public:
  Builder(Engine& e, const Json& project, std::string folder) : engine_(e), tempo_(project), folder_(std::move(folder)) {
    only(project, "project", { "offscreen", "name", "fps", "length_seconds", "tempo", "master", "tracks", "about", "history" });
    if (project.value("offscreen", 0) != 1) throw Error("project: \"offscreen\": 1 is missing, so the version of the file is unknown");
    engine_.length_ = project.value("length_seconds", 0.0);
    if (engine_.length_ <= 0) throw Error("project: \"length_seconds\" must be above 0");

    auto master = std::make_unique<Node>();
    Node* m = engine_.master_ = master.get();
    m->path = "master";
    names_["master"] = m;
    Json settings = project.value("master", Json::object());
    only(settings, "master", { "inserts", "level_db", "pan" });
    fill(settings, "master", *m, { "inserts" });
    inserts(settings, *m);
    pool_.push_back(std::move(master));
    if (!project.contains("tracks") || !project["tracks"].is_array()) throw Error("project: \"tracks\" is missing");
    children(project["tracks"], "", *m, 0);
    connect();
    order();
  }

 private:
  static void only(const Json& o, const std::string& at, const std::set<std::string>& known) {
    if (!o.is_object()) throw Error(at + ": expected an object");
    for (auto& [key, value] : o.items())
      if (!known.count(key)) {
        std::string all;
        for (auto& k : known) all += (all.empty() ? "" : ", ") + k;
        throw Error(at + ": \"" + key + "\" is not known. It can hold: " + all);
      }
  }
  static std::string identity(const Json& o, const std::string& at, const std::string& fallback, std::set<std::string>& used) {
    if (!o.is_object()) throw Error(at + ": expected an object");
    auto id = o.value("id", fallback);
    if (id.empty() || id.find('/') != std::string::npos) throw Error(at + ": every item needs an \"id\" without a slash");
    if (!used.insert(id).second) throw Error(at + ": two items are called \"" + id + "\"");
    return id;
  }
  static std::string join(const std::string& a, const std::string& b) { return a.empty() ? b : a + "/" + b; }

  void fill(const Json& o, const std::string& at, Part& part, std::set<std::string> known) {
    std::vector<std::tuple<std::string, Setting*, Spec>> all;
    part.visit([&](const char* name, Setting& s, Spec spec) { known.insert(name), all.push_back({ name, &s, spec }); });
    only(o, at, known);
    for (auto& [name, setting, spec] : all) load(o.contains(name) ? o[name] : Json(), at + "/" + name, *setting, spec);
  }

  void load(const Json& j, const std::string& path, Setting& s, Spec spec) {
    engine_.settings_[path].push_back(&s);
    float value = spec.initial;
    if (j.is_number()) value = j.get<float>();
    else if (j.is_object()) {
      only(j, path, { "value", "curve", "modulators" });
      if (j.contains("value")) {
        if (!j["value"].is_number()) throw Error(path + ": \"value\" must be a number");
        value = j["value"].get<float>();
      }
      for (auto& p : j.value("curve", Json::array())) {
        if (!p.is_array() || p.size() < 2 || !p[0].is_number() || !p[1].is_number()) throw Error(path + ": a curve point is [seconds, offset] or [seconds, offset, \"hold\"]");
        CurvePoint c;
        c.time = p[0].get<double>(), c.value = p[1].get<float>();
        if (p.size() > 2) c.shape = choose<CurvePoint::Shape>(path, p[2].get<std::string>(), { { "line", CurvePoint::line }, { "hold", CurvePoint::hold }, { "smooth", CurvePoint::smooth } });
        if (!s.curve.empty() && c.time < s.curve.back().time) throw Error(path + ": the curve goes back in time");
        s.curve.push_back(c);
      }
      std::set<std::string> used { "value", "curve" };
      for (auto& m : j.value("modulators", Json::array())) s.modulators.push_back(modulator(m, path, used));
    } else if (!j.is_null()) throw Error(path + ": expected a number, or an object with \"value\", \"curve\" and \"modulators\"");
    if (value < spec.low || value > spec.high) {
      char range[96];
      std::snprintf(range, sizeof range, ": %g is outside %g to %g %s", value, spec.low, spec.high, spec.unit);
      throw Error(path + range);
    }
    s.start(spec, value);
  }

  std::unique_ptr<Modulator> modulator(const Json& m, const std::string& path, std::set<std::string>& used) {
    auto type = m.is_object() ? m.value("type", "") : "";
    auto at = path + "/" + identity(m, path, type, used);
    std::unique_ptr<Modulator> out;
    std::set<std::string> known { "id", "type" };
    switch (choose<int>(at, type, { { "lfo", 0 }, { "envelope", 1 }, { "follow", 2 } })) {
      case 0: {
        auto lfo = std::make_unique<Lfo>();
        lfo->shape = choose(at, m.value("shape", "sine"), kLfoShapes), lfo->seed = m.value("seed", uint64_t(1));
        known.insert({ "shape", "seed" });
        out = std::move(lfo);
        break;
      }
      case 1: {
        auto envelope = std::make_unique<EnvelopeModulator>();
        if (m.value("every_note", false)) {
          if (!notes_) throw Error(at + ": \"every_note\" needs a layer that plays notes");
          envelope->noteStarts = notes_;
        }
        known.insert("every_note");
        out = std::move(envelope);
        break;
      }
      default: {
        auto follower = std::make_unique<Follower>();
        links_.push_back({ at, m.value("track", ""), &follower->level });
        known.insert("track");
        out = std::move(follower);
      }
    }
    fill(m, at, *out, known);
    return out;
  }

  std::unique_ptr<Source> source(const Json& j, const std::string& at, double start) {
    if (!j.is_object()) throw Error(at + ": expected an object");
    std::set<std::string> known { "type" };
    std::unique_ptr<Source> out;
    switch (choose<int>(at, j.value("type", ""), { { "tone", 0 }, { "noise", 1 }, { "synth", 2 }, { "file", 3 } })) {
      case 0: {
        auto tone = std::make_unique<Tone>();
        tone->wave = choose(at, j.value("wave", "sine"), kWaves);
        known.insert("wave");
        out = std::move(tone);
        break;
      }
      case 1: {
        auto noise = std::make_unique<Noise>();
        noise->seed = j.value("seed", uint64_t(1));
        noise->pink = choose<bool>(at, j.value("colour", "white"), { { "white", false }, { "pink", true } });
        known.insert({ "seed", "colour" });
        out = std::move(noise);
        break;
      }
      case 2: {
        auto synth = std::make_unique<Synth>();
        notes(j, at, start, *synth);
        synth->unison = j.value("unison", 1), synth->seed = j.value("seed", uint64_t(1));
        if (synth->unison < 1 || synth->unison > Synth::kMaxUnison) throw Error(at + ": \"unison\" goes from 1 to 9");
        notes_ = &synth->noteStarts;
        auto waves = kWaves;
        waves.push_back({ "noise", Wave::noise });
        std::set<std::string> used;
        synth->visit([&](const char* name, Setting&, Spec) { used.insert(name); });
        for (auto& o : j.value("oscillators", standardOscillators())) {
          auto osc = std::make_unique<Oscillator>();
          osc->id = identity(o, at, "", used), osc->wave = choose(at + "/" + osc->id, o.value("wave", "saw"), waves);
          fill(o, at + "/" + osc->id, *osc, { "id", "wave" });
          synth->oscillators.push_back(std::move(osc));
        }
        if (synth->oscillators.empty() || synth->oscillators.size() > Synth::kMaxOscillators) throw Error(at + ": a synth has 1 to 4 oscillators");
        known.insert({ "notes", "unison", "seed", "oscillators" });
        out = std::move(synth);
        break;
      }
      default: {
        auto player = std::make_unique<Player>();
        auto file = j.value("file", "");
        if (file.empty()) throw Error(at + ": \"file\" is missing");
        try { player->recording = recording(file[0] == '/' ? file : folder_ + "/" + file); }
        catch (const Error& e) { throw Error(at + ": " + e.what()); }
        player->loop = j.value("loop", false) && player->recording->length() > 0;
        known.insert({ "file", "loop" });
        out = std::move(player);
      }
    }
    fill(j, at, *out, known);
    return out;
  }

  // Notes are placed in seconds ("start", "length") or in beats ("beat", "beats"), from the start of the layer.
  void notes(const Json& j, const std::string& at, double start, Synth& synth) {
    double firstBeat = tempo_.beats(start);
    int index = 0;
    for (auto& n : j.value("notes", Json::array())) {
      auto where = at + " note " + std::to_string(++index);
      only(n, where, { "start", "length", "beat", "beats", "pitch", "velocity" });
      Note note { n.value("start", 0.0), n.value("length", 0.5), 0, n.value("velocity", 0.8f) };
      if (n.contains("beat")) {
        double beat = firstBeat + n["beat"].get<double>();
        note.start = tempo_.seconds(beat) - start, note.length = tempo_.seconds(beat + n.value("beats", 1.0)) - start - note.start;
      }
      if (note.start < 0 || note.length <= 0) throw Error(where + ": starts before its layer, or has no length");
      if (!n.contains("pitch")) throw Error(where + ": \"pitch\" is missing");
      note.pitch = pitchOf(n["pitch"], where);
      synth.notes.push_back(note);
    }
    std::stable_sort(synth.notes.begin(), synth.notes.end(), [](const Note& a, const Note& b) { return a.start < b.start; });
    for (auto& n : synth.notes) synth.noteStarts.push_back(n.start);
  }

  void inserts(const Json& j, Node& node) {
    std::set<std::string> used { "level_db", "pan", "source" };
    if (j.contains("children")) for (auto& c : j["children"]) if (c.is_object()) used.insert(c.value("id", ""));
    for (auto& i : j.value("inserts", Json::array())) {
      auto type = i.is_object() ? i.value("type", "") : "";
      auto id = identity(i, node.path, type, used), at = node.path + "/" + id;
      auto effect = choose(at, type, kEffects)();
      effect->id = id;
      std::set<std::string> known { "id", "type", "bypass" };
      if (auto* f = dynamic_cast<Filter*>(effect.get())) {
        f->steep = choose<bool>(at, std::to_string(i.value("slope", 12)), { { "12", false }, { "24", true } });
        known.insert("slope");
      }
      if (auto* c = dynamic_cast<Compressor*>(effect.get())) {
        if (i.contains("listen_to")) links_.push_back({ at, i["listen_to"].get<std::string>(), &c->key });
        known.insert("listen_to");
      }
      if (auto* e = dynamic_cast<Equaliser*>(effect.get())) {
        std::set<std::string> bands { "mix" };
        for (auto& b : i.value("bands", Json::array())) {
          auto band = std::make_unique<Equaliser::Band>();
          band->id = identity(b, at, "", bands), band->shape = choose(at + "/" + band->id, b.value("shape", "bell"), kBandShapes);
          fill(b, at + "/" + band->id, *band, { "id", "shape" });
          e->add(std::move(band));
        }
        known.insert("bands");
      }
      fill(i, at, *effect, known);
      effect->prepare();
      if (!i.value("bypass", false)) node.inserts.push_back(std::move(effect));
      else spare_.push_back(std::move(effect));  // settings of a bypassed effect can still be edited
    }
  }

  void children(const Json& list, const std::string& at, Node& parent, double start) {
    if (!list.is_array()) throw Error((at.empty() ? "project" : at) + ": expected a list of layers");
    std::set<std::string> used;
    if (at.empty()) used.insert("master");
    for (auto& j : list) {
      auto id = identity(j, at.empty() ? "project" : at, "", used);
      child(j, join(at, id), parent, start);
    }
  }

  Node& add(const std::string& path, Node& parent, double start) {
    auto owned = std::make_unique<Node>();
    Node& node = *owned;
    pool_.push_back(std::move(owned));
    node.path = path, node.start = std::llround(start / kTickSeconds);
    auto out = std::make_unique<Send>();
    out->from = &node, out->to = &parent, out->route = true;
    engine_.sends_.push_back(std::move(out));
    return node;
  }

  void child(const Json& j, const std::string& path, Node& parent, double parentStart) {
    double start = std::llround((parentStart + j.value("start", 0.0)) / kTickSeconds) * kTickSeconds;
    if (start < 0) throw Error(path + ": starts before the project");
    Node& node = add(path, parent, start);
    if (!names_.emplace(path, &node).second) repeated_.insert(path);
    node.muted = j.value("mute", false);
    notes_ = nullptr;
    if (j.value("solo", false)) solo_.push_back(&node);
    if (j.contains("source") && !j.contains("clips")) node.source = source(j["source"], path + "/source", start);
    fill(j, path, node, { "id", "name", "kind", "start", "mute", "solo", "source", "children", "clips", "inserts", "sends", "colour" });
    choose<int>(path, j.value("kind", "layer"), { { "layer", 0 }, { "track", 0 }, { "group", 0 }, { "bus", 0 } });
    inserts(j, node);
    notes_ = nullptr;
    sends(j, node);
    if (!j.contains("clips")) {
      if (j.contains("children")) children(j["children"], path, node, start);
      return;
    }
    // The same sound at several places. Every clip shares the settings, so one edit changes them all.
    std::set<std::string> used;
    for (auto& c : j["clips"]) {
      auto id = identity(c, path + " clips", "", used);
      only(c, path + " clip " + id, { "id", "name", "start", "layers", "mute" });
      double at = std::llround((start + c.value("start", 0.0)) / kTickSeconds) * kTickSeconds;
      if (at < 0) throw Error(path + " clip " + id + ": starts before the project");
      Node& clip = add(path, node, at);
      clip.level.start({ 0, -120, 24, "dB", true }, 0), clip.pan.start({ 0, -1, 1, "" }, 0);
      clip.muted = c.value("mute", false);
      if (j.contains("source")) clip.source = source(j["source"], path + "/source", at);
      notes_ = nullptr;
      if (!j.contains("children")) continue;
      Json chosen = j["children"];
      if (c.contains("layers")) {
        chosen = Json::array();
        for (auto& name : c["layers"]) {
          auto found = std::find_if(j["children"].begin(), j["children"].end(), [&](auto& x) { return Json(x.value("id", "")) == name; });
          if (found == j["children"].end()) throw Error(path + " clip " + id + ": there is no layer called " + name.dump());
          chosen.push_back(*found);
        }
      }
      children(chosen, path, clip, at);
    }
  }

  void sends(const Json& j, Node& node) {
    std::set<std::string> used { "level_db", "pan", "source" };
    for (auto& i : node.inserts) used.insert(i->id);
    if (j.contains("children")) for (auto& c : j["children"]) used.insert(c.value("id", ""));
    for (auto& s : j.value("sends", Json::array())) {
      auto to = s.is_object() ? s.value("to", "") : "";
      auto at = node.path + "/" + identity(s, node.path, "to-" + to, used);
      auto send = std::make_unique<Send>();
      send->from = &node, send->beforeFader = s.value("before_fader", false);
      targets_.push_back({ at, to, send.get() });
      fill(s, at, *send, { "id", "to", "before_fader" });
      engine_.sends_.push_back(std::move(send));
    }
  }

  Node& named(const std::string& at, const std::string& name) {
    auto it = names_.find(name);
    if (it == names_.end()) throw Error(at + ": there is no track called \"" + name + "\"");
    if (repeated_.count(name)) throw Error(at + ": \"" + name + "\" plays in several clips, so follow its track instead");
    return *it->second;
  }

  void connect() {
    for (auto& [at, name, level] : links_) *level = &named(at, name).loud;
    for (auto& [at, name, send] : targets_) send->to = &named(at, name);
    for (auto& s : engine_.sends_) s->to->inputs.push_back(s.get());
    if (solo_.empty()) return;
    std::set<Node*> heard, passed;
    std::function<void(Node*)> up = [&](Node* n) {                            // where a soloed track goes
      heard.insert(n);
      if (passed.insert(n).second) for (auto& s : engine_.sends_) if (s->from == n) up(s->to);
    };
    std::function<void(Node*)> down = [&](Node* n) {                          // and what it is made of
      up(n);
      for (auto* s : n->inputs) if (s->route) down(s->from);
    };
    for (auto* n : solo_) down(n);
    for (auto& n : pool_) if (!heard.count(n.get())) n->muted = true;
  }

  void order() {  // a node is calculated after everything that feeds it
    std::map<Node*, int> state;
    std::vector<Node*> sorted;
    std::function<void(Node*)> visit = [&](Node* n) {
      if (state[n] == 2) return;
      if (state[n] == 1) throw Error(n->path + ": its sends come back to itself");
      state[n] = 1;
      for (auto* s : n->inputs) visit(s->from), n->delayIn = std::max(n->delayIn, s->from->delayOut);
      n->delayOut = n->delayIn;
      for (auto& i : n->inserts) n->delayOut += i->latency() / kTick;
      for (auto* s : n->inputs) s->held.resize(size_t(n->delayIn - s->from->delayOut));
      state[n] = 2;
      sorted.push_back(n);
    };
    for (auto& n : pool_) visit(n.get());
    for (auto* n : sorted)
      for (auto& p : pool_) if (p.get() == n) { engine_.nodes_.push_back(std::move(p)); break; }
    engine_.spare_ = std::move(spare_);
  }

  struct Link { std::string at, name; const float** level; };
  struct Target { std::string at, name; Send* send; };
  Engine& engine_;
  Tempo tempo_;
  std::string folder_;
  std::vector<std::unique_ptr<Node>> pool_;
  std::vector<std::unique_ptr<Effect>> spare_;
  std::map<std::string, Node*> names_;
  std::set<std::string> repeated_;
  std::vector<Link> links_;
  std::vector<Target> targets_;
  std::vector<Node*> solo_;
  const std::vector<double>* notes_ = nullptr;
};

double Node::tail() const {
  double t = 0.05;
  for (auto& i : inserts) t += i->tail();
  return t;
}

Engine::Engine(const Json& project, const std::string& folder, double startSeconds) {
  try { Builder(*this, project, folder); }
  catch (const nlohmann::json::exception& e) { throw Error(std::string("the project file has a value of the wrong kind: ") + e.what()); }
  now_ = 0;
  if (startSeconds > 0) skim(startSeconds);
  else for (int i = 0; i < master_->delayOut; ++i) tick(ready_[0], ready_[1]);
}
Engine::~Engine() = default;

// Gets to a start point quickly: settings move through all the earlier time, and sound is only calculated for the last
// part, long enough for echoes and reverbs to fill again.
void Engine::skim(double target) {
  FastSmallNumbers fast;
  std::map<const Node*, double> tails;
  double longest = 0;
  for (auto& n : nodes_) {
    double t = 0;
    for (auto* s : n->inputs) t = std::max(t, tails[s->from]);
    longest = std::max(longest, tails[n.get()] = t + n->tail());
  }
  auto goal = int64_t(target / kTickSeconds);
  auto from = std::max<int64_t>(0, goal - int64_t((longest + 0.5) / kTickSeconds));
  for (; now_ < from; ++now_)
    for (auto& n : nodes_) {
      double t = double(now_ - n->delayIn - n->start) * kTickSeconds;
      if (n->source) n->source->skim(t, double(from - n->start) * kTickSeconds);
      for (auto& i : n->inserts) { i->tick(t); t -= double(i->latency()) / kRate; }
      n->level.tick(t), n->pan.tick(t);
      for (auto* s : n->inputs) if (!s->route) s->level.tick(double(now_ - s->from->delayOut - s->from->start) * kTickSeconds);
    }
  auto* wanted = std::exchange(captured_, nullptr);
  while (now_ < goal + master_->delayOut) tick(ready_[0], ready_[1]);
  captured_ = wanted;
  position_ = goal * kTick;
  auto extra = size_t(std::llround(target * kRate) - position_);
  std::vector<float> unused(extra * 2);
  render(unused.data(), unused.data() + extra, extra);
}

void Engine::tick(float* left, float* right) {
  for (auto& n : nodes_) n->loud = n->loudNext;
  size_t stem = 0;
  for (auto& n : nodes_) {
    double t = double(now_ - n->delayIn - n->start) * kTickSeconds;
    float l[kTick] {}, r[kTick] {};
    bool sound = false;
    for (auto* s : n->inputs) {
      if (!s->route) s->level.tick(double(now_ - s->from->delayOut - s->from->start) * kTickSeconds);
      const auto& from = s->beforeFader ? s->from->before : s->from->out;
      bool live = s->from->awake && !s->from->muted;
      if (!live && s->active == 0) { if (n.get() == master_) ++stem; continue; }
      float a[2][kTick];
      for (int ch = 0; ch < 2; ++ch)
        for (int i = 0; i < kTick; ++i) a[ch][i] = live ? from[ch][i] * (s->route ? 1.f : s->level.at(i)) : 0;
      if (!s->held.empty()) {
        auto& slot = s->held[s->slot];
        s->slot = (s->slot + 1) % s->held.size();
        for (int ch = 0; ch < 2; ++ch) for (int i = 0; i < kTick; ++i) std::swap(a[ch][i], slot[size_t(ch * kTick + i)]);
        s->active = live ? int(s->held.size()) : s->active - 1;
      }
      for (int i = 0; i < kTick; ++i) l[i] += a[0][i], r[i] += a[1][i];
      if (n.get() == master_) {
        if (captured_) {
          auto& out = (*captured_)[stem];
          size_t at = out.size() - 2 * kTick;
          for (int i = 0; i < kTick; ++i) out[at + size_t(2 * i)] = a[0][i], out[at + size_t(2 * i) + 1] = a[1][i];
        }
        ++stem;
      }
      sound = true;
    }
    if (n->source) sound |= n->source->run(t, l, r);
    n->quiet = sound ? 0 : n->quiet + kTickSeconds;
    bool wasAwake = n->awake;
    n->awake = sound || n->quiet < n->tail();
    if (wasAwake && !n->awake) for (auto& i : n->inserts) i->clear();
    for (auto& i : n->inserts) {
      i->tick(t);
      if (n->awake) i->process(t, l, r);
      t -= double(i->latency()) / kRate;
    }
    n->level.tick(t), n->pan.tick(t);
    float peak = 0;
    if (n->awake) {
      for (int i = 0; i < kTick; ++i) {
        float g = n->level.at(i), p = n->pan.at(i);
        n->before[0][i] = l[i], n->before[1][i] = r[i];
        n->out[0][i] = l[i] * g * std::min(1.f, 1 - p), n->out[1][i] = r[i] * g * std::min(1.f, 1 + p);
        peak = std::max({ peak, std::abs(n->out[0][i]), std::abs(n->out[1][i]) });
      }
    }
    n->loudNext = n->muted ? 0 : std::max(peak, n->loud * 0.9917f);  // falls by about 20 dB in 0.1 s
  }
  for (int i = 0; i < kTick; ++i) left[i] = master_->awake ? master_->out[0][i] : 0, right[i] = master_->awake ? master_->out[1][i] : 0;
  ++now_;
}

void Engine::render(float* left, float* right, size_t frames) {
  FastSmallNumbers fast;
  for (size_t done = 0; done < frames;) {
    if (left_ == 0) {
      if (captured_) for (auto& s : *captured_) s.resize(s.size() + 2 * kTick);
      tick(ready_[0], ready_[1]);
      left_ = kTick;
    }
    size_t n = std::min(size_t(left_), frames - done), at = size_t(kTick - left_);
    std::copy_n(ready_[0] + at, n, left + done), std::copy_n(ready_[1] + at, n, right + done);
    left_ -= int(n), done += n, position_ += int64_t(n);
  }
}

void Engine::set(const std::string& path, float value) {
  auto it = settings_.find(path);
  if (it == settings_.end()) throw Error("there is no setting at " + path);
  for (auto* s : it->second) s->set(std::clamp(value, s->spec().low, s->spec().high));
}

std::vector<SettingInfo> Engine::settings() const {
  std::vector<SettingInfo> out;
  for (auto& [path, all] : settings_) out.push_back({ path, all[0]->base(), all[0]->spec() });
  return out;
}

float Engine::peak(const std::string& path) const {
  float p = -1;
  for (auto& n : nodes_) if (n->path == path) p = std::max(p, n->loudNext);
  if (p < 0) throw Error("there is no track at " + path);
  return p;
}

std::vector<std::string> Engine::stems() const {
  std::vector<std::string> out;
  for (auto* s : master_->inputs) out.push_back(s->from->path);
  return out;
}

Json Engine::catalogue() {
  auto list = [](Part& p) {
    Json out = Json::object();
    p.visit([&](const char* name, Setting&, Spec s) { out[name] = { { "initial", s.initial }, { "low", s.low }, { "high", s.high }, { "unit", s.unit } }; });
    return out;
  };
  Json out;
  Tone tone; Noise noise; Synth synth; Oscillator oscillator; Player player; Lfo lfo; EnvelopeModulator envelope; Follower follower; Node node; Send send; Equaliser::Band band;
  out["layer"] = list(node), out["send"] = list(send);
  out["sources"] = { { "tone", list(tone) }, { "noise", list(noise) }, { "synth", list(synth) }, { "file", list(player) } };
  out["oscillator"] = list(oscillator);
  for (auto& [name, create] : kEffects) out["effects"][name] = list(*create());
  out["equaliser_band"] = list(band);
  out["modulators"] = { { "lfo", list(lfo) }, { "envelope", list(envelope) }, { "follow", list(follower) } };
  return out;
}

Json& settingAt(Json& project, const std::string& path) {
  Json* here = &project;
  for (size_t from = 0; from <= path.size();) {
    size_t to = std::min(path.find('/', from), path.size());
    auto part = path.substr(from, to - from);
    from = to + 1;
    if (part == "main" && here->is_object() && here->value("type", "") == "synth" && !here->contains("oscillators"))
      (*here)["oscillators"] = standardOscillators();
    Json* next = nullptr;
    for (auto* list : { "tracks", "children", "inserts", "sends", "bands", "oscillators", "modulators" })
      if (here->is_object() && here->contains(list))
        for (auto& item : (*here)[list]) {
          auto standard = item.contains("to") ? "to-" + item.value("to", "") : item.value("type", "");
          if (!next && item.value("id", standard) == part) next = &item;
        }
    if (!next && from <= path.size() && (!here->is_object() || !here->contains(part))) throw Error("the project does not hold " + path);
    here = next ? next : &(*here)[part];
  }
  return *here;
}

Studio::Studio(const Json& project, std::string folder)
    : project_(project), folder_(std::move(folder)), current_(std::make_unique<Engine>(project_, folder_)) {}

void Studio::render(float* left, float* right, size_t frames) {
  constexpr size_t kFade = kRate / 100;
  current_->render(left, right, frames);
  if (!leaving_) return;
  std::vector<float> l(std::min(frames, kFade - faded_)), r(l.size());
  leaving_->render(l.data(), r.data(), l.size());
  for (size_t i = 0; i < l.size(); ++i) {
    float g = float(++faded_) / kFade;
    left[i] = l[i] + (left[i] - l[i]) * g, right[i] = r[i] + (right[i] - r[i]) * g;
  }
  if (faded_ == kFade) leaving_.reset();
}

void Studio::set(const std::string& path, float value) {
  current_->set(path, value);
  auto& place = settingAt(project_, path);
  (place.is_object() ? place["value"] : place) = value;
}
void Studio::replace(const Json& project) {
  auto next = std::make_unique<Engine>(project, folder_, current_->position());
  project_ = project;
  change(std::move(next));
}
void Studio::seek(double seconds) { change(std::make_unique<Engine>(project_, folder_, seconds)); }
void Studio::change(std::unique_ptr<Engine> next) { leaving_ = std::move(current_), current_ = std::move(next), faded_ = 0; }

}  // namespace offscreen
