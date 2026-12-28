#pragma once
#include <string>

namespace offscreen {

std::string sha256(const std::string& data);  // 32 bytes
std::string hex(const std::string& bytes);
std::string base64url(const std::string& bytes);

}  // namespace offscreen
