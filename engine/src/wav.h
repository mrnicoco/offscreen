// Reads and writes WAV files.
#pragma once
#include <string>
#include "sources.h"

namespace offscreen {

std::shared_ptr<const Recording> readWav(const std::string& data, const std::string& name);

class WavWriter {
 public:
  WavWriter(const std::string& path, bool asFloat);  // 48 kHz stereo, 32-bit float or 24-bit
  ~WavWriter();
  WavWriter(const WavWriter&) = delete;
  void write(const float* left, const float* right, size_t frames);
  void close();  // throws if the file could not be written in full

 private:
  std::string path_;
  FILE* file_;
  bool float_;
  size_t frames_ = 0;
};

}  // namespace offscreen
