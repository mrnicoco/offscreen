// A message between the programs: JSON, and bytes that belong to it. In a pipe, the sizes of both come first.
#pragma once
#include <cstdint>
#include <cstring>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>

namespace offscreen {

using Json = nlohmann::json;
struct Error : std::runtime_error { using std::runtime_error::runtime_error; };

constexpr int kRate = 48000;

struct Message { Json json; std::string bytes; };

inline std::string text(const Json& j) { return j.dump(-1, ' ', false, Json::error_handler_t::replace); }
inline void putSize(std::string& out, size_t n) { for (int i = 0; i < 4; ++i) out.push_back(char(n >> (8 * i) & 255)); }
inline uint32_t getSize(const char* p) {
  uint32_t n = 0;
  for (int i = 0; i < 4; ++i) n |= uint32_t(uint8_t(p[i])) << (8 * i);
  return n;
}

// For pipes: the size of the JSON, the size of the bytes, the JSON, the bytes.
inline std::string packed(const Message& m) {
  auto j = text(m.json);
  std::string out;
  out.reserve(8 + j.size() + m.bytes.size());
  putSize(out, j.size()), putSize(out, m.bytes.size());
  return out += j, out += m.bytes;
}

// For the server, where a message knows its own size: the size of the JSON, the JSON, the bytes.
inline std::string binary(const Message& m) {
  auto j = text(m.json);
  std::string out;
  out.reserve(4 + j.size() + m.bytes.size());
  putSize(out, j.size());
  return out += j, out += m.bytes;
}
inline Message unbinary(const std::string& s) {
  if (s.size() < 4 || getSize(s.data()) > s.size() - 4) throw Error("a message from the server was cut");
  auto n = getSize(s.data());
  return { Json::parse(s.begin() + 4, s.begin() + 4 + n), s.substr(4 + n) };
}

}  // namespace offscreen
