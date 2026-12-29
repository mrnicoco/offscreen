// Builds the sound of a project file: layers inside tracks inside groups, sends to buses, and the master.
#pragma once
#include <map>
#include "effects.h"
#include "headphones.h"
#include "reading.h"
#include "sources.h"
#include "workers.h"

namespace offscreen {

struct Node;

struct Send : Part {
  Setting level;
  Node *from = nullptr, *to = nullptr;
  bool route = false;               // the normal output of a node into its parent, always at full level
  bool beforeFader = false;
  std::vector<std::array<float, 2 * kTick>> held;  // lines up paths that have different delays
  size_t slot = 0;
  std::vector<const Place*> around;  // for headphones: where its sound comes from, and the groups that turn with it
  int active = 0;                   // ticks for which held sound still has to come out
  void visit(const Visit& f) override { f("level_db", level, { 0, -120, 24, "dB", true }); }
};

struct Node : Part {
  static constexpr int kBlock = 32;  // most ticks calculated in one go

  std::string path, name;
  int order = 0;                    // its place in the project file
  int64_t start = 0;                // in ticks from the start of the project
  Setting level, pan;
  Place place;                      // only used for headphones, by the node that holds them
  std::unique_ptr<Headphones> headphones;  // its inputs come from around the head, instead of being added up
  std::vector<Node*> placed;        // everything whose place counts for them
  bool muted = false;
  Shape shape;                      // of a clip
  std::unique_ptr<Source> source;
  std::vector<double> hits;         // when it is hit, if it belongs to a drum pad
  std::vector<std::unique_ptr<Effect>> inserts;
  std::vector<Send*> inputs;
  std::vector<Node*> listensTo;     // tracks that control one of its settings
  std::vector<Node*> needs;         // everything that must be calculated before it
  int depth = 0;                    // longest way from a node that needs nothing
  int delayIn = 0, delayOut = 0;    // in ticks
  float before[2][kBlock * kTick] {}, out[2][kBlock * kTick] {};
  std::array<bool, kBlock> awake {};
  double quiet = 1e9;               // seconds since the last sound came in
  float loudest = 0;                // falls slowly, for the meters and the listeners
  Loudness loud;
  int lastTick = 0;                 // the last tick of the block before
  std::vector<Listener*> listeners;  // of its settings
  int64_t shift = 0;                // ticks that loops went back in all
  size_t turns = 0;                 // how many times it went back
  std::atomic<int64_t> done { 0 };  // the last block that is ready to be read

  void visit(const Visit& f) override {
    f("level_db", level, { 0, -120, 24, "dB", true });
    f("pan", pan, { 0, -1, 1, "" });
  }
  double tail() const;
  void skip(int64_t ticks);         // from the start of the project, without sound
  // `parts` receives what each input adds, in order, if it is not null.
  void run(int64_t now, int ticks, std::vector<std::vector<float>>* parts, const struct Loop& loop);

 private:
  void goBack(int64_t now, int64_t ticks);
  float rising = 1;                 // a sound that is cut into starts softly
};

// A part that repeats. Sources and settings go back to its start, while echoes and reverbs ring on.
struct Loop {
  int64_t from = 0, to = 0;         // in ticks. Nothing repeats if they are equal
  struct Turn { int64_t now, back; };
  std::vector<Turn> turns;          // when the first nodes went back, and by how much. The others follow after their delay
};

// The notes of one layer, in seconds from the start of the project.
struct Melody {
  std::string path, name;
  int channel = 0, program = -1;
  std::vector<Note> notes;
  std::vector<Control> controls;
  bool drums = false;               // its pitches choose pads
};

// A layer that plays plugins of another computer, and what that computer has to calculate.
struct Bake { std::string path, key, state; Json job; };  // the state is "ready", "old" or "missing"

struct SettingInfo { std::string path; float value; Spec spec; };

class Engine {
 public:
  // `folder` is where the recordings named in the project are found.
  // `workers` shares the calculation between cores, and must outlive the engine.
  // `alone` is the address of a track, group, bus or layer to hear instead of the master.
  // `headphones` puts every track at its place around the head, before the effects of the master.
  Engine(const Json& project, const std::string& folder, double startSeconds = 0, Workers* workers = nullptr, const std::string& alone = "", bool headphones = false);
  ~Engine();

  void render(float* left, float* right, size_t frames);
  double position() const;  // in the project
  void loop(double from, double to);           // 0 and 0 to go on after the end
  double length() const { return length_; }

  // Changes a base value while playing, with a 5 ms glide. Anything else needs a new Engine (see Studio).
  void set(const std::string& path, float value);
  std::vector<SettingInfo> settings() const;
  float peak(const std::string& path) const;
  std::map<std::string, float> reductions() const;  // of every compressor and limiter that works now, in dB
  std::map<std::string, float> peaks() const;  // of every layer, track, group and bus, now

  // Each track, group and bus as it enters the master. Together they add up to the input of the master.
  std::vector<std::string> stems() const;
  void captureStems(std::vector<std::vector<float>>* perStem) { captured_ = perStem; }

  std::vector<Melody> melodies() const;        // of what is heard and not muted, in the order of the project

  const std::set<std::string>& files() const { return files_; }  // the recordings that are heard, as the project calls them
  std::vector<Bake> bakes() const;             // of every layer with plugins, each key once

  static Json catalogue();  // every source, effect and modulator with its settings and their ranges

 private:
  static constexpr int kBlock = Node::kBlock;
  friend class Builder;
  void calculate(int ticks);
  void goTo(double seconds);
  std::vector<std::unique_ptr<Node>> nodes_;   // in the order in which they are calculated
  std::vector<std::unique_ptr<Send>> sends_;
  std::vector<std::unique_ptr<Effect>> spare_; // bypassed, but still editable
  std::map<std::string, std::vector<Setting*>> settings_;
  std::set<std::string> files_;
  Node* master_ = nullptr;
  double length_ = 0;
  int64_t now_ = 0, position_ = 0;             // they go on counting in a loop
  Loop loop_;
  int64_t block_ = 0;
  int ready_ = 0, taken_ = 0;                  // samples of the last block, and how many were handed out
  Workers* workers_;
  std::vector<std::vector<float>>* captured_ = nullptr;
};

// The place of a setting inside the project file. Creates it if the file leaves the setting at its initial value.
Json& settingAt(Json& project, const std::string& path);

// A project that keeps playing while it is edited.
class Studio {
 public:
  Studio(const Json& project, std::string folder, int threads = 0, std::string alone = "", double seconds = 0, bool headphones = false);  // 0 threads takes all cores
  void render(float* left, float* right, size_t frames);
  void set(const std::string& path, float value);
  void replace(const Json& project) { replace(project, headphones_); }  // any edit at all, joined with a 10 ms crossfade
  void replace(const Json& project, bool headphones);
  void seek(double seconds);
  void loop(double from, double to);
  double position() const { return current_->position(); }
  const Engine& engine() const { return *current_; }
  const Json& project() const { return project_; }

 private:
  void change(std::unique_ptr<Engine> next);
  Json project_;
  std::string folder_, alone_;
  bool headphones_;
  Workers workers_;
  std::unique_ptr<Engine> current_, leaving_;
  size_t faded_ = 0;
  double loopFrom_ = 0, loopTo_ = 0;
};

}  // namespace offscreen
