#include "kit.h"

namespace offscreen {
namespace {

Json noise(double decay) { return { { "type", "noise" }, { "attack_s", 0.001 }, { "decay_s", decay } }; }
Json falling(double hz, double extra, double over, double decay) {  // a skin, whose pitch falls after the hit
  return { { "type", "tone" }, { "hz", { { "value", hz }, { "curve", { { 0, extra, "smooth" }, { over, 0 } } } } }, { "attack_s", 0.001 }, { "decay_s", decay } };
}
Json filter(const char* type, double hz) { return { { "type", type }, { "cutoff_hz", hz } }; }

}  // namespace

Json starterPad(int key) {
  auto pad = [&](const char* id, const char* name, double level, Json sound) {
    Json out { { "id", id }, { "name", name }, { "key", key }, { "level_db", level } };
    out.update(sound);
    return out;
  };
  auto metal = [&](const char* id, const char* name, double level, double decay, double hz) {
    return pad(id, name, level, { { "source", noise(decay) }, { "inserts", Json::array({ filter("highpass", hz) }) } });
  };
  auto hat = [&](const char* id, const char* name, double decay) {
    auto out = metal(id, name, -14, decay, 7500);
    out["choke"] = "hats";
    return out;
  };
  auto tom = [&](const char* id, const char* name, double hz) { return pad(id, name, -6, { { "source", falling(hz, hz * 0.6, 0.1, 0.5) } }); };
  switch (key) {
    case 35: return pad("kick-low", "Low kick", -3, { { "source", falling(42, 80, 0.1, 0.7) } });
    case 36: return pad("kick", "Kick", -3, { { "children", Json::array({
      { { "id", "skin" }, { "source", falling(48, 120, 0.07, 0.5) } },
      { { "id", "click" }, { "level_db", -18 }, { "source", noise(0.02) } } }) } });
    case 38: case 40: return pad(key == 38 ? "snare" : "snare-2", key == 38 ? "Snare" : "Snare 2", -6, { { "children", Json::array({
      { { "id", "skin" }, { "level_db", -4 }, { "source", falling(key == 38 ? 185 : 215, 90, 0.04, 0.16) } },
      { { "id", "wires" }, { "level_db", -5 }, { "source", noise(0.22) }, { "inserts", Json::array({ filter("highpass", 1600) }) } } }) } });
    case 37: return pad("side-stick", "Side stick", -10, { { "source", falling(820, 400, 0.01, 0.05) } });
    case 39: return pad("clap", "Clap", -8, { { "source", noise(0.16) }, { "inserts", Json::array({ filter("bandpass", 1300) }) } });
    case 41: return tom("tom-floor", "Floor tom", 72);
    case 43: return tom("tom-floor-high", "High floor tom", 86);
    case 45: return tom("tom-low", "Low tom", 102);
    case 47: return tom("tom-mid", "Mid tom", 121);
    case 48: return tom("tom-high-mid", "High mid tom", 144);
    case 50: return tom("tom-high", "High tom", 171);
    case 42: return hat("hat-closed", "Closed hat", 0.07);
    case 44: return hat("hat-pedal", "Pedal hat", 0.05);
    case 46: return hat("hat-open", "Open hat", 0.6);
    case 49: return metal("crash", "Crash", -12, 2.2, 3500);
    case 57: return metal("crash-2", "Crash 2", -12, 1.8, 4200);
    case 51: return metal("ride", "Ride", -16, 1.1, 6000);
    case 59: return metal("ride-2", "Ride 2", -16, 0.9, 6800);
  }
  auto id = "key-" + std::to_string(key), name = "Key " + std::to_string(key);  // anything else is a short ring
  return pad(id.c_str(), name.c_str(), -12, { { "source", falling(220 * std::exp2((key - 48) / 24.0), 60, 0.02, 0.15) } });
}

}  // namespace offscreen
