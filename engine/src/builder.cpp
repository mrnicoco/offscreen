// Turns a project file into an engine, and explains what is wrong with it if it can't.
#include "builder.h"
#include "files.h"
#include "kit.h"
#include "plugin.h"
#include "sampler.h"
#include "score.h"

namespace offscreen {
namespace {

const std::vector<std::pair<std::string, Wave>> kWaves { { "sine", Wave::sine }, { "triangle", Wave::triangle }, { "saw", Wave::saw }, { "square", Wave::square } };
const std::vector<std::pair<std::string, Lfo::Shape>> kLfoShapes { { "sine", Lfo::sine }, { "triangle", Lfo::triangle }, { "saw", Lfo::saw },
  { "square", Lfo::square }, { "steps", Lfo::steps }, { "drift", Lfo::drift } };
const std::vector<std::pair<std::string, Equaliser::Band::Shape>> kBandShapes { { "bell", Equaliser::Band::bell },
  { "low_shelf", Equaliser::Band::lowShelf }, { "high_shelf", Equaliser::Band::highShelf } };

const std::vector<std::pair<std::string, Sampler::Voicing>> kVoicings { { "poly", Sampler::poly }, { "mono", Sampler::mono }, { "legato", Sampler::legato } };
const std::vector<std::pair<std::string, ZoneGroup::On>> kTriggers { { "press", ZoneGroup::press }, { "first", ZoneGroup::first }, { "legato", ZoneGroup::legato },
  { "release", ZoneGroup::release }, { "pedal_down", ZoneGroup::pedalDown }, { "pedal_up", ZoneGroup::pedalUp } };
const std::vector<std::pair<std::string, ZoneGroup::Shape>> kGroupFilters { { "none", ZoneGroup::none }, { "lowpass", ZoneGroup::low }, { "highpass", ZoneGroup::high },
  { "bandpass", ZoneGroup::band }, { "notch", ZoneGroup::notch } };
const std::vector<std::pair<std::string, ZoneGroup::Mode>> kModes { { "resample", ZoneGroup::resample }, { "tone", ZoneGroup::tone }, { "texture", ZoneGroup::texture } };
const std::vector<std::pair<std::string, bool>> kRounds { { "cycle", false }, { "random", true } };

template <class T> std::function<std::unique_ptr<Effect>()> make() { return [] { return std::make_unique<T>(); }; }
template <Filter::Mode mode> std::function<std::unique_ptr<Effect>()> makeFilter() {
  return [] { auto f = std::make_unique<Filter>(); f->mode = mode; return f; };
}
const std::vector<std::pair<std::string, std::function<std::unique_ptr<Effect>()>>> kEffects {
  { "lowpass", makeFilter<Filter::low>() }, { "highpass", makeFilter<Filter::high>() }, { "bandpass", makeFilter<Filter::band>() },
  { "equaliser", make<Equaliser>() }, { "compressor", make<Compressor>() }, { "limiter", make<Limiter>() }, { "saturator", make<Saturator>() },
  { "echo", make<Echo>() }, { "reverb", make<Reverb>() }, { "width", make<Width>() } };

Json standardOscillators() { return Json::array({ Json { { "id", "main" }, { "wave", "saw" } } }); }

}  // namespace

class Builder {
 public:
  Builder(Engine& e, const Json& project, std::string folder, const std::string& alone, bool headphones) : engine_(e), sequencer_(checked(project)), tempo_(project.value("tempo", Json())), folder_(std::move(folder)) {
    engine_.length_ = project.value("length_seconds", 0.0);
    if (engine_.length_ <= 0) throw Error("project: \"length_seconds\" must be above 0");

    std::set<std::string> used;
    for (auto& s : project.value("signals", Json::array())) {
      auto id = identity(s, "signals", "", used), at = "signal " + id;
      only(s, at, { "id", "name", "rate", "values" });
      auto values = std::make_shared<std::vector<float>>(s.value("values", std::vector<float>()));
      if (values->empty() || s.value("rate", 24.0) <= 0) throw Error(at + ": \"values\" is a list of numbers, and \"rate\" tells how many there are per second");
      signals_[id] = { values, s.value("rate", 24.0) };
    }
    fps_ = project.value("fps", 24.0);

    auto master = std::make_unique<Node>();
    Node* m = engine_.master_ = master.get();
    m->path = "master";
    owner_ = m;
    names_["master"] = m;
    Json settings = project.value("master", Json::object());
    only(settings, "master", { "inserts", "level_db", "pan" });
    fill(settings, "master", *m, { "inserts" });
    inserts(settings, *m);
    pool_.push_back(std::move(master));
    if (!project.contains("tracks") || !project["tracks"].is_array()) throw Error("project: \"tracks\" is missing");
    children(project["tracks"], "", *m, 0);
    connect();
    if (!alone.empty()) listenTo(alone);
    if (headphones) placeAround(*engine_.master_);
    if (alone.empty()) onlySoloed();
    order();
    loadPlayed();
  }

 private:
  static const Json& checked(const Json& project) {
    only(project, "project", { "offscreen", "name", "fps", "length_seconds", "tempo", "signatures", "patterns", "master", "tracks", "about", "history", "film", "signals", "comments", "markers" });
    if (project.value("offscreen", 0) != 1) throw Error("project: \"offscreen\": 1 is missing, so the version of the file is unknown");
    return project;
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
    std::set<std::string> known { "id", "type", "bypass" };
    switch (choose<int>(at, type, { { "lfo", 0 }, { "envelope", 1 }, { "follow", 2 }, { "signal", 3 }, { "velocity", 4 }, { "key", 5 }, { "random", 6 }, { "control", 7 } })) {
      case 0: {
        auto lfo = std::make_unique<Lfo>();
        lfo->shape = choose(at, m.value("shape", "sine"), kLfoShapes), lfo->seed = m.value("seed", uint64_t(1));
        known.insert({ "shape", "seed", "every_beats", "every_frames" });
        double beats = m.value("every_beats", 0.0), frames = m.value("every_frames", 0.0), start = owner_ ? double(owner_->start) * kTickSeconds : 0;
        if (int(m.contains("every_beats")) + int(m.contains("every_frames")) + int(m.contains("rate_hz")) > 1) throw Error(at + ": choose one of \"rate_hz\", \"every_beats\" and \"every_frames\"");
        if (beats < 0 || frames < 0 || (beats == 0 && m.contains("every_beats")) || (frames == 0 && m.contains("every_frames"))) throw Error(at + ": the length of a cycle must be above 0");
        if (beats > 0) lfo->turns = [this_ = tempo_, start, beats, first = tempo_.beats(start)](double t) { return (this_.beats(start + t) - first) / beats; };
        if (frames > 0) lfo->turns = [speed = fps_ / frames](double t) { return t * speed; };
        if (m.value("every_note", false)) {
          if (!eachNote_) throw Error(at + ": \"every_note\" gives each note an LFO of its own, which only works in a group of a sampler");
          lfo->everyNote = true, lfo->seed ^= mark(at);
        }
        known.insert("every_note");
        out = std::move(lfo);
        break;
      }
      case 1: {
        auto envelope = std::make_unique<EnvelopeModulator>();
        if (m.value("every_note", false)) {
          if (!notes_) throw Error(at + ": \"every_note\" needs a layer that plays notes");
          envelope->noteStarts = notes_, envelope->everyNote = eachNote_;
        }
        known.insert("every_note");
        out = std::move(envelope);
        break;
      }
      case 3: {
        auto signal = std::make_unique<SignalModulator>();
        auto found = signals_.find(m.value("signal", ""));
        if (found == signals_.end()) throw Error(at + ": there is no signal called \"" + m.value("signal", "") + "\"");
        signal->values = found->second.first, signal->rate = found->second.second, signal->hit = hit_;
        signal->start = owner_ ? double(owner_->start) * kTickSeconds : 0, signal->prepare();
        known.insert("signal");
        out = std::move(signal);
        break;
      }
      case 4: case 5: case 6: {
        if (!eachNote_) throw Error(at + ": it differs from note to note, which only works in a group of a sampler");
        auto note = std::make_unique<NoteModulator>(type == "velocity" ? NoteModulator::velocity : type == "key" ? NoteModulator::key : NoteModulator::random);
        note->seed = m.value("seed", uint64_t(1)) ^ mark(at);
        if (type == "random") known.insert("seed");
        out = std::move(note);
        break;
      }
      case 7: {
        auto control = std::make_unique<ControlModulator>();
        if (!score_) throw Error(at + ": it needs a layer that plays notes");
        control->value.start({ 0, 0, 1, "" }, 0);
        if (auto* c = moved(m.value("control", ""), at)) follow(control->value, *c, 0, [](float x) { return x; });
        known.insert("control");
        out = std::move(control);
        break;
      }
      default: {
        auto follower = std::make_unique<Follower>();
        links_.push_back({ at, m.value("track", ""), &follower->listener, owner_ });
        follower->listener.hit = hit_;
        known.insert("track");
        out = std::move(follower);
      }
    }
    out->bypassed = m.value("bypass", false);
    fill(m, at, *out, known);
    if (auto* lfo = dynamic_cast<Lfo*>(out.get()); lfo && lfo->everyNote && !lfo->rate.steady()) throw Error(at + ": the speed of an LFO with \"every_note\" can differ from note to note, but not move during one");
    return out;
  }

  // What the player does with a control, or nothing if the layer has no such control.
  const Control* moved(const std::string& id, const std::string& at) const {
    if (id == "bend" || !isControl(id)) throw Error(at + ": choose \"pressure\" or \"cc0\" to \"cc119\" as the control");
    return score_->control(id);
  }
  // A number of its own for each address, so that two random modulators are not the same.
  static uint64_t mark(const std::string& at) {
    uint64_t h = 1469598103934665603ull;
    for (unsigned char c : at) h = (h ^ c) * 1099511628211ull;
    return h;
  }

  // The source of a layer. Inside a drum pad it plays again at every hit.
  std::unique_ptr<Source> source(const Json& j, const std::string& at, double start) {
    if (!hits_) return oneSource(j, at, start);
    auto out = std::make_unique<Hits>();
    out->hits = *hits_;
    auto* hits = std::exchange(hits_, nullptr);
    for (size_t i = 0; i < std::clamp<size_t>(hits->size(), 1, Hits::kVoices); ++i) {
      auto voice = std::make_unique<Hits::Voice>();
      voice->next = i, hit_ = &voice->start, notes_ = nullptr, score_ = nullptr;
      voice->source = oneSource(j, at, start);
      if (dynamic_cast<Drums*>(voice->source.get())) throw Error(at + ": a drum pad can't hold another drum track");
      out->voices.push_back(std::move(voice));
    }
    hits_ = hits, hit_ = nullptr;
    return out;
  }

  std::unique_ptr<Source> oneSource(const Json& j, const std::string& at, double start) {
    if (!j.is_object()) throw Error(at + ": expected an object");
    std::set<std::string> known { "type" };
    std::unique_ptr<Source> out;
    switch (choose<int>(at, j.value("type", ""), { { "tone", 0 }, { "noise", 1 }, { "synth", 2 }, { "file", 3 }, { "drums", 4 }, { "plugin", 5 }, { "sampler", 6 } })) {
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
        sequencer_.read(j, at, start, *synth), synth->performance.prepare(synth->controls);
        synth->unison = j.value("unison", 1), synth->seed = j.value("seed", uint64_t(1));
        if (synth->unison < 1 || synth->unison > Synth::kMaxUnison) throw Error(at + ": \"unison\" goes from 1 to 9");
        notes_ = &synth->noteStarts, score_ = synth.get();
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
        known.insert({ "notes", "placements", "controls", "midi", "unison", "seed", "oscillators" });
        out = std::move(synth);
        break;
      }
      case 4: {
        auto drums = std::make_unique<Drums>();
        drums->channel = 10;
        sequencer_.read(j, at, start, *drums);
        notes_ = &drums->noteStarts, score_ = drums.get();
        known.insert({ "notes", "placements", "controls", "midi" });
        out = std::move(drums);
        break;
      }
      case 5: {
        out = plugin(j, at, start);
        known.insert({ "plugins", "file", "notes", "placements", "controls", "midi", "tail_s", "bend_range", "take" });
        break;
      }
      case 6: {
        out = sampler(j, at, start);
        known.insert({ "groups", "notes", "placements", "controls", "midi", "voicing", "voices", "switch", "seed" });
        break;
      }
      default: {
        auto player = std::make_unique<Player>();
        auto file = j.value("file", "");
        if (file.empty()) throw Error(at + ": \"file\" is missing");
        player->recording = recording(file, at);
        player->loop = j.value("loop", false) && player->recording->length() > 0;
        known.insert({ "file", "loop" });
        out = std::move(player);
      }
    }
    fill(j, at, *out, known);
    if (auto* sampler = dynamic_cast<Sampler*>(out.get())) {
      sampler->cast();
      samplers_.push_back({ sampler, owner_, at });
    }
    return out;
  }

  // Where a file is. The library is shared, so it can also lie beside the folder of the project.
  std::string placeOf(const std::string& file) const {
    if (file[0] == '/') return file;
    auto own = folder_ + "/" + file;
    return file.rfind("library/", 0) || hasFile(own) ? own : folder_ + "/../" + file;
  }
  std::shared_ptr<const Recording> recording(const std::string& file, const std::string& at) {
    engine_.files_.insert(file);
    try { return recordingAt(placeOf(file)); }
    catch (const Error& e) { throw Error(at + ": " + e.what()); }
  }

  std::unique_ptr<Source> sampler(const Json& j, const std::string& at, double start) {
    auto out = std::make_unique<Sampler>();
    sequencer_.read(j, at, start, *out), out->performance.prepare(out->controls);
    out->voicing = choose(at, j.value("voicing", "poly"), kVoicings), out->limit = j.value("voices", 64), out->seed = j.value("seed", uint64_t(1));
    if (out->limit < 1 || out->limit > 256) throw Error(at + ": \"voices\" goes from 1 to 256");
    if (j.contains("switch")) out->firstKey = keyOf(j["switch"], at);
    out->beats = [tempo = tempo_, start](double t) { return tempo.beats(start + t); };
    notes_ = &out->noteStarts, score_ = out.get();
    std::set<std::string> used { "groups", "notes", "placements", "controls", "midi" };
    out->visit([&](const char* name, Setting&, Spec) { used.insert(name); });
    size_t zones = 0;
    for (auto& g : j.value("groups", Json::array())) {
      auto group = std::make_unique<ZoneGroup>();
      group->id = identity(g, at, "", used);
      auto where = at + "/" + group->id;
      group->on = choose(where, g.value("play_on", "press"), kTriggers), group->filter = choose(where, g.value("filter", "none"), kGroupFilters);
      group->mode = choose(where, g.value("mode", "resample"), kModes), group->randomRounds = choose(where, g.value("rounds", "cycle"), kRounds);
      group->steep = choose<bool>(where, std::to_string(g.value("slope", 12)), { { "12", false }, { "24", true } });
      group->oneShot = g.value("one_shot", false), group->muted = g.value("mute", false), group->choke = g.value("choke", ""), group->limit = g.value("voices", 0);
      if (group->limit < 0 || group->limit > 256) throw Error(where + ": \"voices\" goes from 1 to 256, and 0 sets no limit");
      if (g.contains("switch")) group->key = keyOf(g["switch"], where);
      if (group->dynamics = g.value("dynamics", ""); !group->dynamics.empty()) {
        group->dynamic.start({ 0, 0, 1, "" }, 0);
        if (auto* c = moved(group->dynamics, where)) follow(group->dynamic, *c, c->points[0].second, [](float x) { return x; }), group->played = true;
      }
      std::set<std::string> inside;
      for (auto& z : g.value("zones", Json::array())) group->zones.push_back(zone(z, where, inside));
      zones += group->zones.size();
      eachNote_ = true;
      fill(g, where, *group, { "id", "name", "zones", "play_on", "filter", "mode", "rounds", "slope", "one_shot", "mute", "choke", "voices", "switch", "dynamics" });
      eachNote_ = false;
      out->groups.push_back(std::move(group));
    }
    if (zones > 4096) throw Error(at + ": a sampler holds 4096 zones at most");
    return out;
  }

  static int keyOf(const Json& j, const std::string& at) {
    int key = int(std::lround(pitchOf(j, at)));
    if (key < 0 || key > 127) throw Error(at + ": a key goes from 0 to 127");
    return key;
  }

  std::unique_ptr<Zone> zone(const Json& j, const std::string& group, std::set<std::string>& used) {
    auto z = std::make_unique<Zone>();
    z->id = identity(j, group, "", used);
    auto at = group + "/" + z->id;
    only(j, at, { "id", "name", "file", "root", "keys", "velocities", "key_fades", "velocity_fades", "tune", "level_db", "pan", "start", "end", "loop", "round", "reverse", "beats" });
    auto pair = [&](const char* name) -> const Json* {
      if (!j.contains(name)) return nullptr;
      if (!j[name].is_array() || j[name].size() != 2) throw Error(at + ": \"" + name + "\" is a list of two, the lowest and the highest");
      return &j[name];
    };
    if (z->file = j.value("file", ""); z->file.empty()) throw Error(at + ": \"file\" is missing");
    if (!hasFile(placeOf(z->file))) throw Error(at + ": cannot open the recording " + z->file);
    if (auto* k = pair("keys")) z->low = keyOf((*k)[0], at), z->high = keyOf((*k)[1], at);
    if (auto* v = pair("velocities")) z->soft = (*v)[0], z->loud = (*v)[1];
    if (auto* f = pair("key_fades")) z->keyIn = (*f)[0], z->keyOut = (*f)[1];
    if (auto* f = pair("velocity_fades")) z->softIn = (*f)[0], z->loudOut = (*f)[1];
    if (z->low > z->high || z->soft < 0 || z->loud > 1 || z->soft >= z->loud) throw Error(at + ": \"keys\" go from low to high, and \"velocities\" from soft to loud, between 0 and 1");
    if (std::min({ z->keyIn, z->keyOut, z->softIn, z->loudOut }) < 0) throw Error(at + ": a fade can't be below 0");
    z->root = j.contains("root") ? pitchOf(j["root"], at) : j.contains("keys") ? float(z->low) : 60.f;
    double db = j.value("level_db", 0.0);
    z->tune = j.value("tune", 0.f), z->gain = dbToGain(float(db)), z->pan = j.value("pan", 0.f), z->round = j.value("round", 0), z->reverse = j.value("reverse", false), z->beats = j.value("beats", 0.0);
    if (db < -120 || db > 48 || std::abs(z->tune) > 96 || std::abs(z->pan) > 1) throw Error(at + ": \"level_db\" goes from -120 to 48, \"tune\" from -96 to 96 semitones and \"pan\" from -1 to 1");
    if (z->round < 0 || z->round > 128 || z->beats < 0) throw Error(at + ": \"round\" counts from 1 to 128, and \"beats\" can't be below 0");
    z->start = j.value("start", int64_t(0)), z->end = j.value("end", int64_t(0));
    if (z->start < 0 || z->end < 0 || (z->end > 0 && z->end <= z->start)) throw Error(at + ": \"start\" and \"end\" count the samples of the file, and the end comes after the start");
    if (j.contains("loop")) {
      auto& l = j["loop"];
      only(l, at + " loop", { "from", "to", "crossfade", "alternate", "until_release" });
      z->loop = { l.value("from", int64_t(0)), l.value("to", int64_t(0)), l.value("crossfade", int64_t(0)), l.value("alternate", false), l.value("until_release", false) };
      if (z->loop.from < 0 || z->loop.to - z->loop.from < 2 || z->loop.fade < 0) throw Error(at + ": a loop goes \"from\" one sample of the file \"to\" a later one");
    }
    return z;
  }

  std::unique_ptr<Source> plugin(const Json& j, const std::string& at, double start) {
    auto out = std::make_unique<Plugin>();
    out->path = at;
    sequencer_.read(j, at, start, *out);
    for (auto& p : out->placements)
      if (p.shape.gain != 1 || p.shape.fadeIn > 0 || p.shape.fadeOut > 0) throw Error(at + ": a placement can't have a gain or fades on a plugin track. Use \"velocity\", or a curve on the level of the track");
    out->tail = j.value("tail_s", 4.0), out->bendRange = j.value("bend_range", 2.0), out->turn = j.value("take", 1);
    if (out->tail < 0 || out->tail > 60 || out->bendRange <= 0 || out->bendRange > 96) throw Error(at + ": \"tail_s\" goes from 0 to 60 seconds, and \"bend_range\" up to 96 semitones");
    out->input = j.value("file", "");
    if (!out->input.empty()) out->recording = recording(out->input, at);
    notes_ = &out->noteStarts, score_ = out.get();
    if (!j.contains("plugins") || !j["plugins"].is_array() || j["plugins"].empty()) throw Error(at + ": \"plugins\" is a list with an instrument, then effects");
    std::set<std::string> used { "plugins", "file", "notes", "placements", "controls", "midi" };
    for (auto& p : j["plugins"]) {
      Plugin::Chained c;
      c.id = identity(p, at, "", used);
      auto where = at + "/" + c.id;
      only(p, where, { "id", "name", "plugin", "state", "parameters", "bypass" });
      c.uid = p.value("plugin", ""), c.state = p.value("state", ""), c.bypassed = p.value("bypass", false);
      if (c.uid.size() != 32 || c.uid.find_first_not_of("0123456789ABCDEF") != std::string::npos) throw Error(where + ": \"plugin\" is the 32 letters and digits that name a plugin in the list of installed plugins");
      const Json parameters = p.value("parameters", Json::object());
      for (auto& [number, value] : parameters.items()) {
        auto to = where + "/parameters/" + number;
        if (number.empty() || number.size() > 10 || number.find_first_not_of("0123456789") != std::string::npos) throw Error(to + ": a parameter goes by its number");
        if (value.is_object() && !value.contains("value")) throw Error(to + ": \"value\" is missing");
        auto setting = std::make_unique<Setting>();
        load(value, to, *setting, { 0, 0, 1, "" });
        if (follows(*setting)) throw Error(to + ": a plugin is played ahead of time, so it can't follow another track. Use an LFO, an envelope or a curve");
        c.parameters.push_back({ number, std::move(setting) }), c.written.push_back(value.dump());
      }
      out->chain.push_back(std::move(c));
    }
    out->prepare(folder_, tempo_, start);
    return out;
  }

  static bool follows(Setting& s) {
    bool found = false;
    for (auto& m : s.modulators) {
      found |= dynamic_cast<Follower*>(m.get()) != nullptr;
      m->visit([&](const char*, Setting& inner, Spec) { found |= follows(inner); });
    }
    return found;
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
        if (i.contains("listen_to")) links_.push_back({ at, i["listen_to"].get<std::string>(), &c->key, owner_ });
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
    auto* drums = dynamic_cast<const Drums*>(parent.source.get());
    std::vector<std::vector<Hit>> pads;
    if (drums) pads = hits(*drums, list, at);
    size_t index = 0;
    for (auto& j : list) {
      auto id = identity(j, at.empty() ? "project" : at, "", used);
      bool pad = j.contains("key");
      if (pad && !drums) throw Error(join(at, id) + ": \"key\" makes a drum pad, so it only works directly inside a track with a \"drums\" source");
      auto* outer = std::exchange(hits_, pad ? &pads[index] : hits_);
      child(j, join(at, id), parent, start);
      hits_ = outer, ++index;
    }
  }

  // The hits of each pad. A pad plays to its end, unless another pad of its choke group is hit or it is gated.
  static std::vector<std::vector<Hit>> hits(const Drums& drums, const Json& pads, const std::string& at) {
    auto keyOf = [&](const Json& pad) { return pad.contains("key") ? int(std::lround(pitchOf(pad["key"], at + "/" + pad.value("id", "")))) : -1000; };
    std::map<int, std::vector<std::pair<std::string, std::string>>> groups;  // per key, the pad and the group that it cuts
    std::set<std::string> known;
    for (auto& pad : pads) {
      known.insert(pad.value("id", ""));
      if (auto group = pad.value("choke", ""); !group.empty()) groups[keyOf(pad)].push_back({ pad.value("id", ""), group });
    }
    for (auto& p : drums.placements)
      for (auto& name : p.layers) if (!known.count(name)) throw Error(at + ": a placement chooses the pad \"" + name + "\", which does not exist");
    std::vector<std::vector<Hit>> out;
    for (auto& pad : pads) {
      auto& mine = out.emplace_back();
      auto group = pad.value("choke", "");
      int key = keyOf(pad);
      int64_t cut = INT64_MAX / 2, sooner = cut;  // the next hits of the group, seen from the end
      for (size_t i = drums.notes.size(); i-- > 0;) {
        auto& n = drums.notes[i];
        const Placed* placed = n.placement < 0 ? nullptr : &drums.placements[size_t(n.placement)];
        auto plays = [&](const std::string& id) { return !placed || placed->layers.empty() || std::count(placed->layers.begin(), placed->layers.end(), id); };
        int pitch = int(std::lround(n.pitch));
        int64_t start = std::llround(n.start / kTickSeconds);
        if (pitch == key && plays(pad.value("id", ""))) {
          int64_t stop = start < sooner ? sooner : cut;
          if (pad.value("gated", false)) stop = std::min(stop, int64_t(std::llround((n.start + n.length) / kTickSeconds)));
          mine.push_back({ start, stop, n.velocity, placed ? placed->shape : Shape() });
        }
        bool cuts = false;
        if (!group.empty()) for (auto& [id, g] : groups[pitch]) cuts |= g == group && plays(id);
        if (cuts && start < sooner) cut = sooner, sooner = start;
      }
      std::reverse(mine.begin(), mine.end());
    }
    return out;
  }

  Node& add(const std::string& path, Node& parent, double start) {
    auto owned = std::make_unique<Node>();
    Node& node = *owned;
    pool_.push_back(std::move(owned));
    node.path = path, node.order = int(pool_.size()), node.start = std::llround(start / kTickSeconds);
    auto out = std::make_unique<Send>();
    out->from = &node, out->to = &parent, out->route = true;
    engine_.sends_.push_back(std::move(out));
    return node;
  }

  void child(const Json& j, const std::string& path, Node& parent, double parentStart) {
    double start = std::llround((parentStart + j.value("start", 0.0)) / kTickSeconds) * kTickSeconds;
    if (start < 0 && parentStart >= 0) throw Error(path + ": starts before the project");
    Node& node = add(path, parent, start);
    if (!names_.emplace(path, &node).second) repeated_.insert(path);
    node.muted = j.value("mute", false), node.name = j.value("name", j.value("id", ""));
    notes_ = nullptr, score_ = nullptr, owner_ = &node;
    if (j.value("solo", false)) solo_.push_back(&node);
    auto kind = j.value("kind", "layer");
    bool outer = &parent == engine_.master_ || groups_.count(&parent);
    if (outer && kind == "group" && !j.contains("source") && !j.contains("clips")) groups_[&node] = &j;
    if (j.contains("source") && !j.contains("clips")) node.source = source(j["source"], path + "/source", start);
    if (hits_) {
      for (auto& h : *hits_) node.hits.push_back(double(h.start) * kTickSeconds);
      notes_ = &node.hits, score_ = nullptr;
    }
    auto others = std::exchange(links_, {});
    node.place.visit([&](const char* name, Setting& s, Spec spec) {
      if (j.contains(name) && !outer) throw Error(path + ": only a track, a group or a bus has a place, so \"" + name + "\" does not work on a layer inside a track");
      if (outer) load(j.contains(name) ? j[name] : Json(), path + "/" + name, s, spec);
    });
    placeLinks_.insert(placeLinks_.end(), links_.begin(), links_.end());
    links_ = std::move(others);
    fill(j, path, node, { "id", "name", "kind", "start", "mute", "solo", "source", "children", "clips", "inserts", "sends", "colour", "key", "choke", "gated", "azimuth_deg", "elevation_deg", "distance_m", "width_deg" });
    choose<int>(path, j.value("kind", "layer"), { { "layer", 0 }, { "track", 0 }, { "group", 0 }, { "bus", 0 } });
    inserts(j, node);
    notes_ = nullptr, score_ = nullptr;
    sends(j, node);
    if (!j.contains("clips")) {
      if (j.contains("children")) children(j["children"], path, node, start);
      return;
    }
    // The same sound at several places. Every clip shares the settings, so one edit changes them all.
    std::set<std::string> used;
    for (auto& c : j["clips"]) {
      auto id = identity(c, path + " clips", "", used);
      auto where = path + " clip " + id;
      only(c, where, { "id", "name", "start", "offset", "length", "gain_db", "fade_in_s", "fade_out_s", "layers", "mute" });
      double at = std::llround((start + c.value("start", 0.0)) / kTickSeconds) * kTickSeconds;
      double offset = std::llround(c.value("offset", 0.0) / kTickSeconds) * kTickSeconds, length = c.value("length", 0.0);
      if (at < 0) throw Error(where + ": starts before the project");
      if (offset < 0 || length < 0 || (c.contains("length") && length == 0)) throw Error(where + ": starts before its sound, or has no length");
      if (length == 0 && c.value("fade_out_s", 0.0) > 0) throw Error(where + ": \"fade_out_s\" needs a \"length\", because a sound has no fixed end");
      auto shape = shapeOf(c, where);
      constexpr double kSoftCut = 0.003;  // so that a cut makes no click
      if (offset > 0) shape.fadeIn = std::max(shape.fadeIn, kSoftCut);
      if (length > 0) shape.fadeOut = std::max(shape.fadeOut, kSoftCut), shape.end = offset + length;
      shape.start = offset;
      at -= offset;  // the sound starts earlier, and is only heard from the clip on
      Node& clip = add(path, node, at);
      clip.level.start({ 0, -120, 24, "dB", true }, 0), clip.pan.start({ 0, -1, 1, "" }, 0);
      clip.muted = c.value("mute", false), clip.name = node.name, clip.shape = shape;
      owner_ = &clip;
      if (j.contains("source")) clip.source = source(j["source"], path + "/source", at);
      notes_ = nullptr, score_ = nullptr;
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

  void link() {
    for (auto& [at, name, listener, owner] : links_) {
      auto& to = named(at, name);
      listener->track = &to.loud, listener->start = owner->start;
      owner->listeners.push_back(listener);
      owner->listensTo.push_back(&to);
    }
    links_.clear();
  }

  void connect() {
    link();
    for (auto& l : placeLinks_) named(l.at, l.name);  // they are only heard with headphones, but always explained
    for (auto& [at, name, send] : targets_) send->to = &named(at, name);
    for (auto& s : engine_.sends_) s->to->inputs.push_back(s.get());
  }

  void onlySoloed() {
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

  // Hears one track, group, bus or layer instead of the master: after its effects, level and pan, whether it is muted or not.
  void listenTo(const std::string& path) {
    std::map<const Node*, const Node*> parents;
    for (auto& s : engine_.sends_) if (s->route) parents[s->from] = s->to;
    auto isClip = [&](const Node* n) { return parents.count(n) && parents[n]->path == n->path; };
    std::vector<Node*> chosen;  // several, if the layer is inside a track with clips
    for (auto& n : pool_) {
      if (n->path != path || isClip(n.get())) continue;
      bool cut = false;
      for (const Node* p = n.get(); p; p = parents.count(p) ? parents[p] : nullptr) cut |= isClip(p) && p->muted;
      if (!cut) chosen.push_back(n.get());
    }
    if (chosen.empty()) throw Error("there is no track, group, bus or layer that plays at \"" + path + "\"");
    auto owned = std::make_unique<Node>();
    Node* out = engine_.master_ = owned.get();
    pool_.push_back(std::move(owned));
    out->order = int(pool_.size());
    out->level.start({ 0, -120, 24, "dB", true }, 0), out->pan.start({ 0, -1, 1, "" }, 0);
    for (auto* n : chosen) {
      n->muted = false;
      auto s = std::make_unique<Send>();
      s->from = n, s->to = out, s->route = true;
      out->inputs.push_back(s.get());
      engine_.sends_.push_back(std::move(s));
    }
  }

  // ---- Headphones

  // A group whose tracks have places of their own. Its effects would mix them, so a group with effects stays one sound, and
  // so does one that other tracks are sent to.
  bool opens(const Node* n) const {
    auto it = groups_.find(n);
    if (it == groups_.end() || !n->inserts.empty()) return false;
    std::function<bool(const Json&)> inside = [&](const Json& group) {
      for (auto& c : group.value("children", Json::array()))
        if (c.contains("azimuth_deg") || c.contains("elevation_deg") || c.contains("distance_m") || c.contains("width_deg") || (c.value("kind", "") == "group" && inside(c))) return true;
      return false;
    };
    return inside(*it->second) && std::all_of(n->inputs.begin(), n->inputs.end(), [](auto* s) { return s->route; });
  }

  // Every sound that goes into `sink` comes from its place. The tracks of a group that opens go there one by one, each through
  // a copy of the level and pan of the group. The group itself stays for its sends, its meter and those who listen to it.
  void placeAround(Node& sink) {
    std::map<const Node*, Node*> parents;
    for (auto& s : engine_.sends_) if (s->route && s->to != &sink) parents[s->from] = s->to;
    auto old = std::exchange(sink.inputs, {});
    std::set<Node*> placed;
    std::function<void(Node*, Node*, std::vector<Node*>, std::vector<Node*>)> put = [&](Node* n, Node* whose, std::vector<Node*> around, std::vector<Node*> through) {
      if (n == whose && opens(n)) {
        around.insert(around.begin(), n), through.push_back(n);
        for (auto* s : std::vector<Send*>(n->inputs)) put(s->from, s->from, around, through);
        return;
      }
      while (!through.empty()) {
        auto* group = through.back();
        auto& j = *groups_[group];
        Node& copy = add(group->path, sink, double(group->start) * kTickSeconds);
        engine_.sends_.pop_back();
        copy.name = group->name, copy.muted = group->muted, owner_ = &copy;
        fill({ { "level_db", j.value("level_db", Json()) }, { "pan", j.value("pan", Json()) } }, group->path, copy, {});
        route(*n, copy), n = &copy;
        through.pop_back();
      }
      auto& s = route(*n, sink);
      around.insert(around.begin(), whose);
      for (auto* a : around) s.around.push_back(&a->place), placed.insert(a);
    };
    for (auto* s : old) {
      if (!s->route) { sink.inputs.push_back(s); continue; }
      std::vector<Node*> chain { s->from };  // from the outermost group, which matters if one track is heard alone
      while (parents.count(chain[0]) && parents[chain[0]] != engine_.master_ && parents[chain[0]]->path != "master") chain.insert(chain.begin(), parents[chain[0]]);
      std::vector<Node*> around;
      size_t k = 0;
      while (k + 1 < chain.size() && opens(chain[k])) around.insert(around.begin(), chain[k++]);
      put(s->from, chain[k], around, {});
    }
    link();
    sink.headphones = std::make_unique<Headphones>(sink.inputs.size());
    for (auto& l : placeLinks_) {
      if (!placed.count(l.owner)) continue;
      auto& to = named(l.at, l.name);
      l.listener->track = &to.loud, l.listener->start = l.owner->start;
      sink.listeners.push_back(l.listener), sink.listensTo.push_back(&to);
    }
    sink.placed.assign(placed.begin(), placed.end());
    std::sort(sink.placed.begin(), sink.placed.end(), [](auto* a, auto* b) { return a->order < b->order; });
  }

  Send& route(Node& from, Node& to) {
    auto owned = std::make_unique<Send>();
    Send& s = *owned;
    s.from = &from, s.to = &to, s.route = true;
    to.inputs.push_back(&s);
    engine_.sends_.push_back(std::move(owned));
    return s;
  }

  void order() {  // a node is calculated after everything that feeds it
    std::map<Node*, int> state;
    std::vector<Node*> sorted;
    std::function<void(Node*)> visit = [&](Node* n) {
      if (state[n] == 2) return;
      if (state[n] == 1) throw Error(n->path + ": its sends and the tracks it listens to come back to itself");
      state[n] = 1;
      for (auto* s : n->inputs) n->needs.push_back(s->from);
      n->needs.insert(n->needs.end(), n->listensTo.begin(), n->listensTo.end());
      for (auto* o : n->needs) {
        visit(o);
        n->delayIn = std::max(n->delayIn, o->delayOut), n->depth = std::max(n->depth, o->depth + 1);
      }
      n->delayOut = n->delayIn;
      for (auto& i : n->inserts) n->delayOut += i->latency() / kTick;
      for (auto* s : n->inputs) s->held.resize(size_t(n->delayIn - s->from->delayOut));
      state[n] = 2;
      sorted.push_back(n);
    };
    for (auto& n : pool_) visit(n.get());
    std::stable_sort(sorted.begin(), sorted.end(), [](Node* a, Node* b) { return a->depth < b->depth; });
    int longest = 0;
    for (auto* n : sorted) longest = std::max(longest, n->delayOut);
    size_t history = 1;
    while (history < size_t(longest + 2 * Engine::kBlock)) history *= 2;
    for (auto* n : sorted) n->loud.history.assign(history, 0), n->loud.delay = n->delayOut;
    for (auto* n : sorted)
      for (auto& p : pool_) if (p.get() == n) { engine_.nodes_.push_back(std::move(p)); break; }
    engine_.spare_ = std::move(spare_);
  }

  // Loads the recordings that the samplers play, but not for tracks that nobody hears because another one is heard alone.
  void loadPlayed() {
    std::set<const Node*> heard;
    std::function<void(const Node*)> visit = [&](const Node* n) { if (heard.insert(n).second) for (auto* o : n->needs) visit(o); };
    visit(engine_.master_);
    for (auto& [sampler, owner, at] : samplers_) {
      if (!heard.count(owner)) { sampler->rest(); continue; }
      for (auto* z : sampler->played()) z->recording = recording(z->file, at);
    }
  }

  struct Link { std::string at, name; Listener* listener; Node* owner; };
  struct Target { std::string at, name; Send* send; };
  Engine& engine_;
  Sequencer sequencer_;
  Tempo tempo_;
  std::string folder_;
  double fps_ = 24;
  std::map<std::string, std::pair<std::shared_ptr<const std::vector<float>>, double>> signals_;
  std::vector<std::unique_ptr<Node>> pool_;
  std::vector<std::unique_ptr<Effect>> spare_;
  std::map<std::string, Node*> names_;
  std::set<std::string> repeated_;
  std::vector<Link> links_, placeLinks_;  // the second are of the places, which the master moves
  std::vector<Target> targets_;
  struct Sampled { Sampler* sampler; const Node* owner; std::string at; };
  std::vector<Sampled> samplers_;
  std::vector<Node*> solo_;
  const std::vector<double>* notes_ = nullptr;
  const Score* score_ = nullptr;            // of the layer whose settings are being read
  bool eachNote_ = false;                   // whether these are settings that each note can have its own value of
  const std::vector<Hit>* hits_ = nullptr;  // when a drum pad is being read
  const int64_t* hit_ = nullptr;            // the moment of the hit that is being heard
  std::map<const Node*, const Json*> groups_;  // of tracks, not of layers
  Node* owner_ = nullptr;  // the layer whose settings are being read
};

void build(Engine& engine, const Json& project, const std::string& folder, const std::string& alone, bool headphones) {
  try { Builder(engine, project, folder, alone, headphones); }
  catch (const nlohmann::json::exception& e) { throw Error(std::string("the project file has a value of the wrong kind: ") + e.what()); }
}

Json Engine::catalogue() {
  auto list = [](Part& p) {
    Json out = Json::object();
    p.visit([&](const char* name, Setting&, Spec s) { out[name] = { { "initial", s.initial }, { "low", s.low }, { "high", s.high }, { "unit", s.unit } }; if (s.round) out[name]["round"] = true; });
    return out;
  };
  Json out;
  NoteModulator velocity(NoteModulator::velocity), key(NoteModulator::key), random(NoteModulator::random);
  Tone tone; Noise noise; Synth synth; Oscillator oscillator; Player player; Lfo lfo; EnvelopeModulator envelope; Follower follower; SignalModulator signal; Sampler sampler; ZoneGroup group; ControlModulator control; Node node; Send send; Equaliser::Band band;
  out["layer"] = list(node), out["place"] = list(node.place), out["send"] = list(send);
  out["sources"] = { { "tone", list(tone) }, { "noise", list(noise) }, { "synth", list(synth) }, { "file", list(player) }, { "drums", Json::object() }, { "plugin", Json::object() }, { "sampler", list(sampler) } };
  out["sampler_group"] = list(group);
  out["oscillator"] = list(oscillator);
  for (auto& [name, create] : kEffects) out["effects"][name] = list(*create());
  out["drum_kit"] = Json::array();
  for (int key : { 36, 38, 37, 39, 42, 44, 46, 41, 45, 48, 49, 51 }) out["drum_kit"].push_back(starterPad(key));
  out["equaliser_band"] = list(band);
  out["modulators"] = { { "lfo", list(lfo) }, { "envelope", list(envelope) }, { "follow", list(follower) }, { "signal", list(signal) },
    { "velocity", list(velocity) }, { "key", list(key) }, { "random", list(random) }, { "control", list(control) } };
  auto names = [](auto& options) { Json all = Json::array(); for (auto& o : options) all.push_back(o.first); return all; };
  auto yes = Json { false, true };
  Json wave { { "wave", names(kWaves) } }, oscillatorWave = wave;
  oscillatorWave["wave"].push_back("noise");
  // What is chosen from a list instead of set to a number. The first one is the standard.
  out["choices"] = { { "layer", { { "mute", yes }, { "solo", yes } } }, { "pad", { { "gated", yes } } }, { "send", { { "before_fader", yes } } },
    { "sources", { { "tone", wave }, { "noise", { { "colour", { "white", "pink" } } } }, { "file", { { "loop", yes } } }, { "sampler", { { "voicing", names(kVoicings) } } } } },
    { "sampler_group", { { "play_on", names(kTriggers) }, { "one_shot", yes }, { "mute", yes }, { "mode", names(kModes) }, { "rounds", names(kRounds) }, { "filter", names(kGroupFilters) }, { "slope", { 12, 24 } } } }, { "oscillator", oscillatorWave },
    { "effects", Json::object() }, { "equaliser_band", { { "shape", names(kBandShapes) } } },
    { "modulators", { { "lfo", { { "shape", names(kLfoShapes) }, { "every_note", yes }, { "bypass", yes } } }, { "envelope", { { "every_note", yes }, { "bypass", yes } } }, { "follow", { { "bypass", yes } } }, { "signal", { { "bypass", yes } } },
      { "velocity", { { "bypass", yes } } }, { "key", { { "bypass", yes } } }, { "random", { { "bypass", yes } } }, { "control", { { "bypass", yes } } } } } };
  for (auto& [name, create] : kEffects) out["choices"]["effects"][name] = { { "bypass", yes } };
  for (auto* name : { "lowpass", "highpass", "bandpass" }) out["choices"]["effects"][name]["slope"] = { 12, 24 };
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
    for (auto* list : { "tracks", "children", "inserts", "sends", "bands", "oscillators", "modulators", "plugins", "groups", "zones" })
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

}  // namespace offscreen
