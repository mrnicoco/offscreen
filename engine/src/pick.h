// Projects that hold only one part of another: to play a drum pad or a key by itself, or to draw a layer.
#pragma once
#include "reading.h"

namespace offscreen {

// The layer, pad or key at `address` with its own effects and those around it, without sends and without the master.
// A synth or a drum pad plays one note that lasts `seconds`. `pitch` can be null for a drum pad.
Json oneSound(const Json& project, const std::string& address, const Json& pitch, double velocity, double seconds);

// The layer at `address` where it is in time, before its fader. `start` receives its place in seconds.
Json oneLayer(const Json& project, const std::string& address, double& start);

}  // namespace offscreen
