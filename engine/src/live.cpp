#include "live.h"
#include <bit>
#include <cstring>
#include <istream>
#include <ostream>
#include "files.h"
#include "midi.h"
#include "pick.h"
#include "plugin.h"

namespace offscreen {
namespace {

static_assert(std::endian::native == std::endian::little);

void number(std::ostream& out, uint32_t n) { out.write(reinterpret_cast<const char*>(&n), 4); }

std::string interleaved(const std::vector<float>& l, const std::vector<float>& r) {
  std::string out(l.size() * 8, 0);
  for (size_t i = 0; i < l.size(); ++i) std::memcpy(&out[8 * i], &l[i], 4), std::memcpy(&out[8 * i + 4], &r[i], 4);
  return out;
}

// The layers with plugins. Those that need a bake come with their job.
void addBakes(Json& reply, const Engine& engine, bool allJobs) {
  for (auto& b : engine.bakes()) {
    Json j { { "path", b.path }, { "key", b.key }, { "state", b.state } };
    if (allJobs || b.state != "ready") j["job"] = b.job;
    reply["bakes"].push_back(j);
  }
}

Json waveform(const Json& project, const std::string& folder) {
  constexpr size_t kPiece = kRate / 100;
  Json out = Json::array();
  double start = project["tracks"][0].value("start", 0.0);
  Engine engine(project, folder, start);
  std::vector<float> l(kPiece), r(kPiece);
  size_t sounding = 0;
  while (engine.position() < engine.length() - 0.005) {
    engine.render(l.data(), r.data(), kPiece);
    float peak = 0;
    for (size_t i = 0; i < kPiece; ++i) peak = std::max({ peak, std::abs(l[i]), std::abs(r[i]) });
    out.push_back(std::round(std::min(peak, 1.f) * 1000) / 1000);
    if (peak >= 0.0005f) sounding = out.size();
  }
  out.erase(out.begin() + std::ptrdiff_t(sounding), out.end());
  return out;
}

}  // namespace

const Json& Session::projectOf(const Json& j) const {
  if (j.contains("project")) return j["project"];
  if (!studio_) throw Error("load a project first");
  return studio_->project();
}

Json Session::ask(const Json& j, const std::string& data, std::string& out) {
  Json reply = Json::object();
  auto what = j.value("do", "");
  auto folder = j.value("folder", folder_);
  if (what == "check") {
    Engine engine(j.at("project"), folder);
    reply["length"] = engine.length(), reply["settings"] = engine.settings().size(), addBakes(reply, engine, j.value("jobs", false));
    return reply;
  }
  if (what == "catalogue") return Engine::catalogue();
  if (what == "give") {
    if (j.contains("names")) { for (auto& name : j["names"]) if (!hasFile(name)) giveLength(name, 0, kRate); }
    else if (j.contains("frames")) giveLength(j.at("name"), j["frames"], j.at("rate"));
    else giveFile(j.at("name"), data);
    return reply;
  }
  if (what == "piece") {
    auto preview = previewAt(folder + "/" + j.at("layer").get<std::string>());
    if (!j.contains("frames")) { preview->drop(); return reply; }
    auto frames = size_t(std::clamp<int64_t>(j["frames"], 0, 60 * kRate));
    if (!data.empty() && data.size() != frames * 8) throw Error("a piece is 32-bit float stereo, so 8 bytes for each frame");
    std::vector<float> sound(data.size() / 4);
    std::memcpy(sound.data(), data.data(), data.size());
    preview->put(j.at("from"), data.empty() ? nullptr : sound.data(), frames);
    return reply;
  }
  if (what == "forget") { forgetFile(j.at("name")); return reply; }
  if (what == "import-midi") {
    auto file = j.contains("file") ? readFile(j["file"]) : std::optional(data);
    if (!file) throw Error("cannot open " + j["file"].get<std::string>());
    auto midi = readMidi(*file);
    reply["ops"] = midiEdit(projectOf(j), midi, j.value("name", "MIDI file"), { j.value("seconds", 0.0), j.value("own_tempo", false), j.value("track", "") });
    reply["remarks"] = midi.remarks;
    return reply;
  }
  if (what == "export-midi") {
    auto midi = writeMidi(projectOf(j), folder, j.value("track", ""), j.value("pattern", ""));
    out = std::move(midi.data), reply["remarks"] = midi.remarks;
    return reply;
  }
  if (what == "notes") {
    Engine engine(projectOf(j), folder, 0, nullptr, j.value("alone", ""));
    reply["notes"] = Json::array();
    for (auto& m : engine.melodies()) if (!m.drums) for (auto& n : m.notes) reply["notes"].push_back({ n.start, n.length, n.pitch });
    return reply;
  }
  double seconds = std::clamp(j.value("seconds", 2.0), 0.05, 30.0);
  auto sound = [&] { return oneSound(projectOf(j), j.at("at"), j.value("pitch", Json()), j.value("velocity", 0.8), seconds); };
  if (what == "files") {
    double start = 0;
    reply["files"] = Engine(!j.contains("at") ? projectOf(j) : j.value("all", false) ? oneLayer(projectOf(j), j["at"], start) : sound(), folder, 0, nullptr, j.value("alone", "")).files();
    return reply;
  }
  if (what == "sound") {
    Engine engine(sound(), folder);
    std::vector<float> l(size_t(std::llround(seconds * kRate))), r(l.size());
    engine.render(l.data(), r.data(), l.size());
    out = interleaved(l, r);
    return reply;
  }
  if (what == "waveform") {
    double start = 0;
    auto alone = oneLayer(projectOf(j), j.at("at"), start);
    auto name = folder + alone.dump();
    Engine probe(alone, folder, start);  // a bake that arrived changes the picture, but not the project
    for (auto& b : probe.bakes()) name += b.key + b.state;
    if (drawn_.size() > 500) drawn_.clear();
    if (!drawn_.count(name)) drawn_[name] = waveform(alone, folder);
    return { { "rate", 100 }, { "peaks", drawn_[name] } };
  }

  if (what == "load") {
    auto alone = j.value("alone", ""), listen = j.value("listen", "stereo");
    if (listen != "stereo" && listen != "headphones") throw Error("\"listen\" is \"stereo\" or \"headphones\"");
    bool headphones = listen == "headphones";
    if (!studio_ || folder != folder_ || alone != alone_)
      studio_ = std::make_unique<Studio>(j.at("project"), folder, threads_, alone, j.value("seconds", 0.0), headphones), folder_ = folder, alone_ = alone;
    else {
      studio_->replace(j.at("project"), headphones);
      if (j.contains("seconds")) studio_->seek(j["seconds"]);
    }
  } else {
    if (!studio_) throw Error("load a project first");
    if (what == "set") studio_->set(j.at("path"), j.at("value"));
    else if (what == "seek") studio_->seek(std::max(0.0, j.at("seconds").get<double>()));
    else if (what == "loop") studio_->loop(j.value("from", 0.0), j.value("to", 0.0));
    else if (what == "render") {
      auto frames = size_t(std::clamp(j.value("frames", 4800), 1, 480000));
      std::vector<float> l(frames), r(frames);
      reply["from"] = studio_->position();
      studio_->render(l.data(), r.data(), frames);
      out = interleaved(l, r);
      auto tenth = [](float x) { return std::round(x * 10) / 10; };
      for (auto& [path, peak] : studio_->engine().peaks()) reply["peaks"][path] = tenth(gainToDb(peak));
      for (auto& [path, db] : studio_->engine().reductions()) reply["reductions"][path] = tenth(db);
    } else throw Error("unknown command \"" + what + "\"");
  }
  reply["position"] = studio_->position(), reply["length"] = studio_->engine().length();
  return reply;
}

int live(std::istream& in, std::ostream& out, int threads) {
  Session session(threads);
  for (std::string line; std::getline(in, line);) {
    Json reply;
    std::string data;
    try {
      auto command = Json::parse(line);
      std::string given(std::min<size_t>(command.value("bytes", size_t(0)), size_t(1) << 30), 0);
      if (!in.read(given.data(), std::streamsize(given.size()))) return 1;
      reply = session.ask(command, given, data);
    }
    catch (const std::exception& e) { reply = { { "error", e.what() } }, data.clear(); }
    auto text = reply.dump(-1, ' ', false, Json::error_handler_t::replace);
    number(out, uint32_t(text.size())), out << text;
    number(out, uint32_t(data.size())), out << data;
    out.flush();
    if (!out) return 1;
  }
  return 0;
}

}  // namespace offscreen
