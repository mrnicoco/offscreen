#include "headphones.h"

namespace offscreen {

Headphones::Gains Headphones::harmonics(float x, float y, float z) {
  static const auto scale = [] {
    Gains s {};
    for (int l = 0; l <= kOrder; ++l)
      for (int m = 0; m <= l; ++m) {
        double a = m ? 2 : 1;
        for (int k = l - m + 1; k <= l + m; ++k) a /= k;
        s[size_t(l * l + l + m)] = s[size_t(l * l + l - m)] = float(std::sqrt(a));
      }
    return s;
  }();
  Gains out;
  float c = 1, s = 0, first = 1;  // the real and the imaginary part of (x + iy)^m, and 1 * 3 * 5 ... (2m - 1)
  for (int m = 0; m <= kOrder; ++m) {
    float before = 0, p = first;  // the Legendre polynomial of degree l - 1 and l, without its power of the cosine
    for (int l = m; l <= kOrder; ++l) {
      if (l > m) { float next = (float(2 * l - 1) * z * p - float(l + m - 1) * before) / float(l - m); before = p, p = next; }
      auto middle = size_t(l * l + l);
      if (m) out[middle - size_t(m)] = scale[middle - size_t(m)] * p * s;
      out[middle + size_t(m)] = scale[middle + size_t(m)] * p * c;
    }
    float turned = c * x - s * y;
    s = c * y + s * x, c = turned, first *= float(2 * m + 1);
  }
  return out;
}

// The left and the right of a sound lie at both sides of its middle, along the horizontal, so that a width still means
// something for a sound overhead.
std::array<Headphones::Gains, 2> Headphones::encode(const std::array<float, 4>& place) {
  constexpr float kDegree = float(kPi / 180);
  float az = place[0] * kDegree, el = place[1] * kDegree, half = place[3] * kDegree / 2;
  float ca = std::cos(az), sa = std::sin(az), ce = std::cos(el), se = std::sin(el), ch = std::cos(half), sh = std::sin(half);
  float gain = Place::kSpeakers / std::max(0.5f, place[2]);
  std::array<Gains, 2> out;
  for (int side = 0; side < 2; ++side) {
    float t = side ? -sh : sh;
    out[size_t(side)] = harmonics(ce * ca * ch - sa * t, ce * sa * ch + ca * t, se * ch);
    for (auto& g : out[size_t(side)]) g *= gain;
  }
  return out;
}

void Headphones::add(size_t input, const std::vector<const Place*>& around, const float* l, const float* r) {
  std::array<float, 4> place { 0, 0, Place::kSpeakers, 60 };
  for (size_t i = 0; i < around.size(); ++i) {
    auto& p = *around[i];
    if (i == 0) place = { p.azimuth.now(), p.elevation.now(), p.distance.now(), p.width.now() };
    else place[0] += p.azimuth.now(), place[1] += p.elevation.now(), place[2] *= p.distance.now() / Place::kSpeakers;
  }
  auto& in = inputs_[input];
  auto from = in.gains;
  std::array<Gains, 2> last { from[0], from[1] };
  if (place != in.place) {
    auto now = encode(place);
    in.place = place, in.gains[0] = now[0], in.gains[1] = now[1];
    if (std::exchange(in.fresh, false)) last = now;
  }
  float al[kTick], ar[kTick];
  for (int i = 0; i < kTick; ++i) al[i] = l[i] * (float(i + 1) / kTick), ar[i] = r[i] * (float(i + 1) / kTick);
  for (size_t c = 0; c < kChannels; ++c) {
    float* out = &field_[c][at_];
    float a = last[0][c], b = last[1][c], da = in.gains[0][c] - a, db = in.gains[1][c] - b;
    for (int i = 0; i < kTick; ++i) out[i] += l[i] * a + r[i] * b + (al[i] * da + ar[i] * db);
  }
  ringing_ = kTaps / kTick + 1;
}

bool Headphones::take(float* l, float* r) {
  if (ringing_ == 0) return false;
  --ringing_;
  float even[kTick] {}, odd[kTick] {};  // the head is taken as the same on both sides, so the right ear only turns some signs
  static const auto filters = [] {
    std::array<std::array<float, kTaps>, kChannels> f;
    for (size_t c = 0; c < kChannels; ++c) for (size_t t = 0; t < kTaps; ++t) f[c][t] = float(kEar[c][kTaps - 1 - t]) / 32768;
    return f;
  }();
  for (int degree = 0, c = 0; degree <= kOrder; ++degree)
    for (int m = -degree; m <= degree; ++m, ++c) {
      const float* x = &field_[size_t(c)][at_ - (kTaps - 1)];
      const float* f = filters[size_t(c)].data();
      float sum[kTick] {};
      for (int t = 0; t < kTaps; t += 4)
        for (int i = 0; i < kTick; ++i) sum[i] += x[t + i] * f[t] + x[t + i + 1] * f[t + 1] + x[t + i + 2] * f[t + 2] + x[t + i + 3] * f[t + 3];
      auto& side = m < 0 ? odd : even;
      for (int i = 0; i < kTick; ++i) side[i] += sum[i];
    }
  for (int i = 0; i < kTick; ++i) l[i] += even[i] + odd[i], r[i] += even[i] - odd[i];
  at_ += kTick;
  if (at_ + kTick > kRoom) {
    for (auto& c : field_) std::copy(c.begin() + std::ptrdiff_t(at_ - kTaps), c.begin() + std::ptrdiff_t(at_), c.begin()), std::fill(c.begin() + kTaps, c.end(), 0.f);
    at_ = kTaps;
  }
  return true;
}

}  // namespace offscreen
