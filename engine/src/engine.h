// Builds the sound of a project file: layers inside tracks inside groups, sends to buses, and the master.
#pragma once
#include <map>
#include <nlohmann/json.hpp>
#include "effects.h"
#include "sources.h"

namespace offscreen {

using Json = nlohmann::ordered_json;

struct Node;

struct Send : Part {
  Setting level;
  Node *from = nullptr, *to = nullptr;
  bool route = false;               // the normal output of a node into its parent, always at full level
  bool beforeFader = false;
  std::vector<std::array<float, 2 * kTick>> held;  // lines up paths that have different delays
  size_t slot = 0;
  int active = 0;                   // ticks for which held sound still has to come out
  void visit(const Visit& f) override { f("level_db", level, { 0, -120, 24, "dB", true }); }
};

struct Node : Part {
  std::string path;
  int64_t start = 0;                // in ticks from the start of the project
  Setting level, pan;
  bool muted = false;
  std::unique_ptr<Source> source;
  std::vector<std::unique_ptr<Effect>> inserts;
  std::vector<Send*> inputs;
  int delayIn = 0, delayOut = 0;    // in ticks
  float before[2][kTick] {}, out[2][kTick] {};
  bool awake = false;
  double quiet = 1e9;               // seconds since the last sound came in
  float loud = 0, loudNext = 0;     // peak after the fader, for followers and side chains
  void visit(const Visit& f) override {
    f("level_db", level, { 0, -120, 24, "dB", true });
    f("pan", pan, { 0, -1, 1, "" });
  }
  double tail() const;
};

struct SettingInfo { std::string path; float value; Spec spec; };

class Engine {
 public:
  // `folder` is where the recordings named in the project are found.
  Engine(const Json& project, const std::string& folder, double startSeconds = 0);
  ~Engine();

  void render(float* left, float* right, size_t frames);
  double position() const { return position_ / double(kRate); }
  double length() const { return length_; }

  // Changes a base value while playing, with a 5 ms glide. Anything else needs a new Engine (see Studio).
  void set(const std::string& path, float value);
  std::vector<SettingInfo> settings() const;
  float peak(const std::string& path) const;

  // Each track, group and bus as it enters the master. Together they add up to the input of the master.
  std::vector<std::string> stems() const;
  void captureStems(std::vector<std::vector<float>>* perStem) { captured_ = perStem; }

  static Json catalogue();  // every source, effect and modulator with its settings and their ranges

 private:
  friend class Builder;
  void tick(float* left, float* right);
  void skim(double target);
  std::vector<std::unique_ptr<Node>> nodes_;   // in the order in which they are calculated
  std::vector<std::unique_ptr<Send>> sends_;
  std::vector<std::unique_ptr<Effect>> spare_; // bypassed, but still editable
  std::map<std::string, std::vector<Setting*>> settings_;
  Node* master_ = nullptr;
  double length_ = 0;
  int64_t now_ = 0, position_ = 0;
  float ready_[2][kTick] {};
  int left_ = 0;                               // samples of the current tick not handed out yet
  std::vector<std::vector<float>>* captured_ = nullptr;
};

// The place of a setting inside the project file. Creates it if the file leaves the setting at its initial value.
Json& settingAt(Json& project, const std::string& path);

// A project that keeps playing while it is edited.
class Studio {
 public:
  Studio(const Json& project, std::string folder);
  void render(float* left, float* right, size_t frames);
  void set(const std::string& path, float value);
  void replace(const Json& project);           // any edit at all, joined with a 10 ms crossfade
  void seek(double seconds);
  double position() const { return current_->position(); }
  const Engine& engine() const { return *current_; }
  const Json& project() const { return project_; }

 private:
  void change(std::unique_ptr<Engine> next);
  Json project_;
  std::string folder_;
  std::unique_ptr<Engine> current_, leaving_;
  size_t faded_ = 0;
};

}  // namespace offscreen
