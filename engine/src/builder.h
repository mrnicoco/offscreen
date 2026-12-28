#pragma once
#include "engine.h"

namespace offscreen {

void build(Engine& engine, const Json& project, const std::string& folder, const std::string& alone = "", bool headphones = false);

}  // namespace offscreen
