#pragma once
#include <string>

namespace offscreen {

int worker();                              // see worker.cpp
int scanFile(const std::string& path, int first);  // see scan.cpp

}  // namespace offscreen
