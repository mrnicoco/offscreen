#include "live.h"
#include <cstring>
#include <istream>
#include <ostream>
#include "engine.h"

namespace offscreen {
namespace {

void number(std::ostream& out, uint32_t n) { for (int i = 0; i < 4; ++i) out.put(char(n >> (8 * i) & 255)); }

void answer(std::ostream& out, const Json& reply, const std::vector<float>& sound) {
  auto text = reply.dump(-1, ' ', false, Json::error_handler_t::replace);
  number(out, uint32_t(text.size())), out << text;
  number(out, uint32_t(sound.size() * 4));
  for (float x : sound) {
    uint32_t bits;
    std::memcpy(&bits, &x, 4);
    number(out, bits);
  }
  out.flush();
}

// The layers with plugins. Those that need a bake come with their job.
void addBakes(Json& reply, const Engine& engine) {
  for (auto& b : engine.bakes()) {
    Json j { { "path", b.path }, { "key", b.key }, { "state", b.state } };
    if (b.state != "ready") j["job"] = b.job;
    reply["bakes"].push_back(j);
  }
}

}  // namespace

int live(std::istream& in, std::ostream& out, int threads) {
  std::unique_ptr<Studio> studio;
  std::string open;
  for (std::string line; std::getline(in, line);) {
    Json reply = Json::object();
    std::vector<float> sound;
    try {
      auto j = Json::parse(line);
      auto what = j.value("do", "");
      if (what == "check") {
        Engine engine(j.at("project"), j.value("folder", "."));
        reply["length"] = engine.length(), reply["settings"] = engine.settings().size(), addBakes(reply, engine);
      } else if (what == "load") {
        auto folder = j.value("folder", ".");
        if (!studio || open != folder) studio = std::make_unique<Studio>(j.at("project"), folder, threads), open = folder;
        else studio->replace(j.at("project"));
        if (j.contains("seconds")) studio->seek(j["seconds"]);
      } else {
        if (!studio) throw Error("load a project first");
        if (what == "set") studio->set(j.at("path"), j.at("value"));
        else if (what == "seek") studio->seek(std::max(0.0, j.at("seconds").get<double>()));
        else if (what == "render") {
          auto frames = size_t(std::clamp(j.value("frames", 4800), 1, 480000));
          std::vector<float> l(frames), r(frames);
          reply["from"] = studio->position();
          studio->render(l.data(), r.data(), frames);
          sound.resize(2 * frames);
          for (size_t i = 0; i < frames; ++i) sound[2 * i] = l[i], sound[2 * i + 1] = r[i];
          for (auto& [path, peak] : studio->engine().peaks()) reply["peaks"][path] = std::round(gainToDb(peak) * 10) / 10;
        } else throw Error("unknown command \"" + what + "\"");
      }
      if (studio && what != "check") reply["position"] = studio->position(), reply["length"] = studio->engine().length();
    } catch (const std::exception& e) {
      reply = { { "error", e.what() } };
      sound.clear();
    }
    answer(out, reply, sound);
    if (!out) return 1;
  }
  return 0;
}

}  // namespace offscreen
