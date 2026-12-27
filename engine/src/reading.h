// Reads the JSON of a project strictly, and says where a mistake is and what is allowed.
#pragma once
#include <nlohmann/json.hpp>
#include <set>
#include "setting.h"

namespace offscreen {

using Json = nlohmann::ordered_json;

template <class T> T choose(const std::string& at, const std::string& name, const std::vector<std::pair<std::string, T>>& options) {
  std::string all;
  for (auto& [key, value] : options) {
    if (key == name) return value;
    all += (all.empty() ? "" : ", ") + key;
  }
  throw Error(at + ": \"" + name + "\" is not known. Choose one of: " + all);
}

inline void only(const Json& o, const std::string& at, const std::set<std::string>& known) {
  if (!o.is_object()) throw Error(at + ": expected an object");
  for (auto& [key, value] : o.items())
    if (!known.count(key)) {
      std::string all;
      for (auto& k : known) all += (all.empty() ? "" : ", ") + k;
      throw Error(at + ": \"" + key + "\" is not known. It can hold: " + all);
    }
}
inline std::string identity(const Json& o, const std::string& at, const std::string& fallback, std::set<std::string>& used) {
  if (!o.is_object()) throw Error(at + ": expected an object");
  auto id = o.value("id", fallback);
  if (id.empty() || id.find('/') != std::string::npos) throw Error(at + ": every item needs an \"id\" without a slash");
  if (!used.insert(id).second) throw Error(at + ": two items are called \"" + id + "\"");
  return id;
}

}  // namespace offscreen
