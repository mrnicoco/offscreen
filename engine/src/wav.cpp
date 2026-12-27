#include "wav.h"
#include <cstring>
#include <fstream>
#include <iterator>

namespace offscreen {
namespace {
uint32_t little(const unsigned char* p, int bytes) {
  uint32_t v = 0;
  for (int i = bytes; i-- > 0;) v = (v << 8) | p[i];
  return v;
}
float sampleAt(const unsigned char* p, int bits, bool isFloat) {
  if (isFloat) { float f; std::memcpy(&f, p, 4); return f; }
  int bytes = bits / 8;
  return float(int32_t(little(p, bytes) << (32 - bits))) / 2147483648.f;
}
}  // namespace

std::shared_ptr<const Recording> readWav(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) throw Error("cannot open the recording " + path);
  std::vector<unsigned char> d((std::istreambuf_iterator<char>(in)), {});
  if (d.size() < 12 || std::memcmp(&d[0], "RIFF", 4) || std::memcmp(&d[8], "WAVE", 4))
    throw Error(path + " is not a WAV file. Convert it first, for example with: ffmpeg -i file.mp3 file.wav");
  int format = 0, channels = 0, bits = 0;
  auto out = std::make_shared<Recording>();
  for (size_t at = 12; at + 8 <= d.size();) {
    size_t size = little(&d[at + 4], 4), body = at + 8;
    size = std::min(size, d.size() - body);
    if (!std::memcmp(&d[at], "fmt ", 4) && size >= 16) {
      format = int(little(&d[body], 2)), channels = int(little(&d[body + 2], 2));
      out->rate = int(little(&d[body + 4], 4)), bits = int(little(&d[body + 14], 2));
      if (format == 0xFFFE && size >= 26) format = int(little(&d[body + 24], 2));
    } else if (!std::memcmp(&d[at], "data", 4)) {
      bool isFloat = format == 3 && bits == 32, isInteger = format == 1 && (bits == 16 || bits == 24 || bits == 32);
      if ((!isFloat && !isInteger) || channels < 1 || out->rate < 1) throw Error(path + " uses a WAV format that is not supported");
      size_t width = size_t(bits / 8), frame = width * size_t(channels), count = size / frame;
      for (auto& s : out->samples) s.resize(count);
      for (size_t i = 0; i < count; ++i)
        for (int ch = 0; ch < 2; ++ch)
          out->samples[ch][i] = sampleAt(&d[body + i * frame + (ch < channels ? size_t(ch) * width : 0)], bits, isFloat);
      return out;
    }
    at = body + size + (size & 1);
  }
  throw Error(path + " holds no sound");
}

WavWriter::WavWriter(const std::string& path, bool asFloat) : path_(path), file_(std::fopen(path.c_str(), "wb")), float_(asFloat) {
  if (!file_) throw Error("cannot write " + path);
  char empty[44] {};
  std::fwrite(empty, 1, 44, file_);
}
WavWriter::~WavWriter() { if (file_) std::fclose(file_); }

void WavWriter::write(const float* left, const float* right, size_t frames) {
  std::vector<unsigned char> d;
  d.reserve(frames * 8);
  for (size_t i = 0; i < frames; ++i)
    for (float x : { left[i], right[i] }) {
      if (float_) {
        unsigned char b[4];
        std::memcpy(b, &x, 4);
        d.insert(d.end(), b, b + 4);
      } else {
        auto v = int32_t(std::lround(std::clamp(double(x), -1.0, 8388607.0 / 8388608) * 8388608));
        for (int s = 0; s < 24; s += 8) d.push_back((unsigned char)(v >> s));
      }
    }
  std::fwrite(d.data(), 1, d.size(), file_);
  frames_ += frames;
}

void WavWriter::close() {
  uint32_t width = float_ ? 4 : 3, size = uint32_t(frames_ * 2 * width);
  unsigned char h[44];
  auto put = [&](int at, uint32_t v, int bytes) { for (int i = 0; i < bytes; ++i) h[at + i] = (unsigned char)(v >> (8 * i)); };
  std::memcpy(h, "RIFF", 4), std::memcpy(h + 8, "WAVEfmt ", 8), std::memcpy(h + 36, "data", 4);
  put(4, 36 + size, 4), put(16, 16, 4), put(20, float_ ? 3 : 1, 2), put(22, 2, 2), put(24, kRate, 4);
  put(28, kRate * 2 * width, 4), put(32, 2 * width, 2), put(34, 8 * width, 2), put(40, size, 4);
  std::fseek(file_, 0, SEEK_SET);
  std::fwrite(h, 1, 44, file_);
  bool bad = std::ferror(file_) != 0;
  bad |= std::fclose(std::exchange(file_, nullptr)) != 0;
  if (bad) throw Error("could not finish writing " + path_ + ", the disk may be full");
}

}  // namespace offscreen
