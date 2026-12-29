// One VST 3 plugin: loads it, feeds it, keeps its settings, and shows its window. Everything but `process` belongs to the
// main thread, and nothing else may run while `process` does. While it plays live, as in any studio program, only a change of
// the plugin itself has to wait: `live`, `restart` and `state` with new settings.
#pragma once
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <vector>
#include "frames.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstmessage.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "pluginterfaces/vst/ivstunits.h"
#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/processdata.h"

namespace offscreen {

namespace Vst = Steinberg::Vst;
constexpr int kBlock = 256, kLiveBlock = 128;  // samples at once: for a recording, and for somebody who plays

class Plugin {
 public:
  using ParamID = Vst::ParamID;

  Plugin(const std::string& path, const std::string& uid);
  ~Plugin();
  Plugin(const Plugin&) = delete;

  const std::string& uid() const { return uid_; }
  const std::string& name() const { return name_; }
  int latency() const { return latency_; }
  bool hearsNotes() const { return hearsNotes_; }
  std::optional<ParamID> controller(int number, int channel) const;  // the parameter that a MIDI control moves

  Json describe();                         // every parameter that a project can move

  std::string state();                     // a .vstpreset file
  void state(const std::string& preset);   // an empty one brings back the sound that the plugin starts with
  void show(ParamID id, double value);     // moves a knob in the window, and not the sound

  void restart();                          // silence, and ready to play from anywhere
  void live(bool on);                      // whether it has to keep up with a clock. A change restarts it
  bool live() const { return live_; }

  // What the next `process` plays.
  Vst::EventList events { 4096 };
  Vst::ParameterChanges changes;
  void change(ParamID id, int offset, double value);
  // Stereo, replaced by the output.
  void process(float* left, float* right, Vst::ProcessContext& context, int samples = kBlock);
  void takeTurned();                       // the knobs that were moved in the window go into the next `process`

  // What happens in the window.
  std::map<ParamID, double> moved;         // since the last look
  bool touched = false;                    // its settings changed in any way
  bool holding = false;                    // a knob is held right now
  bool renewed = false;                    // the plugin asks to be started again
  std::function<void()> stirred;           // called at each of these
  void settle();                           // hands the moved knobs to the sound part, when nothing plays. Playing live does that by itself

  Steinberg::IPtr<Steinberg::IPlugView> view();

 private:
  class Handler;
  void start();
  void stop();
  void prepare();

  VST3::Hosting::Module::Ptr module_;
  std::string uid_, name_;
  VST3::UID id_;
  Steinberg::IPtr<Vst::IComponent> component_;
  Steinberg::IPtr<Vst::IAudioProcessor> processor_;
  Steinberg::IPtr<Vst::IEditController> controller_;
  Steinberg::IPtr<Vst::IConnectionPoint> componentSide_, controllerSide_;
  Steinberg::IPtr<Handler> handler_;
  std::map<ParamID, double> forSound_;     // moved in the window, not yet heard by the sound part
  std::mutex turning_;                     // for these
  Vst::HostProcessData data_;
  Vst::ParameterChanges answers_;
  std::string first_;                      // the settings right after loading
  bool single_ = false, running_ = false, hearsNotes_ = false, live_ = false;
  int latency_ = 0;
};

Steinberg::FUnknown* hostContext();

}  // namespace offscreen
