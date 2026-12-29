#include "pick.h"
#include <sstream>

namespace offscreen {
namespace {

// Takes out what needs the tracks that are gone.
void strip(Json& x) {
  if (x.is_array()) for (auto& y : x) strip(y);
  if (!x.is_object()) return;
  for (auto* key : { "sends", "listen_to", "solo" }) x.erase(key);
  if (x.contains("modulators")) {
    Json kept = Json::array();
    for (auto& m : x["modulators"]) if (m.value("type", "") != "follow") kept.push_back(m);
    x["modulators"] = kept;
  }
  for (auto& [key, value] : x.items()) strip(value);
}

// The way to a layer: each step holds the layer without its other children.
std::vector<Json> wayTo(const Json& project, const std::string& address) {
  std::vector<Json> out;
  Json list = project.value("tracks", Json::array());
  std::istringstream parts(address);
  for (std::string part; std::getline(parts, part, '/');) {
    Json next;
    for (auto& t : list) if (t.value("id", "") == part) next = t;
    if (next.is_null()) throw Error("there is no layer at \"" + address + "\"");
    list = next.value("children", Json::array());
    out.push_back(next);
  }
  if (out.empty()) throw Error("choose a layer");
  return out;
}

Json with(const Json& project, Json track, double seconds) {
  strip(track);
  Json out { { "offscreen", 1 }, { "length_seconds", seconds } };
  for (auto* key : { "fps", "tempo", "signatures", "patterns", "signals" }) if (project.contains(key)) out[key] = project[key];
  out["tracks"] = Json::array({ track });
  return out;
}

// Leaves one group of a sampler, or one of its zones, which then plays for every key.
void pickOf(Json& source, const std::string& inside, const std::string& address) {
  auto slash = inside.find('/');
  auto keep = [&](Json& holder, const char* list, const std::string& id) -> Json& {
    Json found;
    for (auto& x : holder.value(list, Json::array())) if (x.value("id", "") == id) found = x;
    if (found.is_null() || source.value("type", "") != "sampler") throw Error("there is no group or recording at \"" + address + "\"");
    holder[list] = Json::array({ found });
    return holder[list][0];
  };
  auto& group = keep(source, "groups", inside.substr(0, slash));
  source.erase("switch");
  for (auto* key : { "switch", "mute", "play_on" }) group.erase(key);
  if (slash == std::string::npos) return;
  auto& zone = keep(group, "zones", inside.substr(slash + 1));
  group.erase("dynamics");
  if (!zone.contains("root")) zone["root"] = zone.contains("keys") ? zone["keys"][0] : Json(60);
  for (auto* key : { "keys", "velocities", "key_fades", "velocity_fades", "round" }) zone.erase(key);
}

}  // namespace

Json oneSound(const Json& project, const std::string& whole, const Json& pitch, double velocity, double seconds) {
  auto cut = whole.find("/source/");
  auto address = whole.substr(0, cut);
  auto way = wayTo(project, address);
  if (cut != std::string::npos) pickOf(way.back()["source"], whole.substr(cut + 8), whole);
  Json inner;
  for (size_t i = way.size(); i-- > 0;) {
    auto& layer = way[i];
    for (auto* key : { "start", "clips", "mute" }) layer.erase(key);
    if (layer.contains("source")) {
      auto& source = layer["source"];
      auto type = source.value("type", "");
      if (type == "plugin") throw Error(address + " plays plugins of another computer, so it can't be played at once");
      if (type == "synth" || type == "sampler" || type == "drums") {
        for (auto* key : { "placements", "controls" }) source.erase(key);
        Json key = type == "drums" && !inner.is_null() ? inner.value("key", pitch) : pitch;
        if (key.is_null()) throw Error("choose a \"pitch\" for " + address);
        source["notes"] = Json::array({ { { "start", 0 }, { "length", seconds }, { "pitch", key }, { "velocity", velocity } } });
      }
    }
    if (!inner.is_null()) layer["children"] = Json::array({ inner });
    inner = layer;
  }
  return with(project, inner, seconds);
}

Json oneLayer(const Json& project, const std::string& address, double& start) {
  auto way = wayTo(project, address);
  start = 0;
  for (auto& layer : way) start += layer.value("start", 0.0);
  start = std::max(0.0, start);
  auto layer = way.back();
  for (auto* key : { "clips", "mute", "level_db", "pan" }) layer.erase(key);
  if (way.size() > 1 && layer.contains("key")) {  // a pad plays the notes of its track
    auto track = way[way.size() - 2];
    for (auto* key : { "clips", "mute", "level_db", "pan", "inserts" }) track.erase(key);
    for (auto& pad : track["children"]) {
      if (Json(pad.value("id", "")) == layer["id"]) pad = layer;
      else pad["mute"] = true;
    }
    layer = track;
  }
  layer["start"] = start;
  return with(project, layer, project.value("length_seconds", 1.0));
}

}  // namespace offscreen
