#include "plugin.h"
#include <algorithm>
#include <cmath>
#include "pluginterfaces/base/funknownimpl.h"
#include "public.sdk/source/common/memorystream.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/utility/stringconvert.h"
#include "public.sdk/source/vst/vstpresetfile.h"

namespace offscreen {

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {

class Offscreen : public HostApplication {
 public:
  tresult PLUGIN_API getName(String128 name) override { return StringConvert::convert(std::string("Offscreen"), name) ? kResultTrue : kInternalError; }
};

std::string plain(const TChar* s) { return StringConvert::convert(s); }

}  // namespace

FUnknown* hostContext() {
  static Offscreen host;
  return static_cast<IHostApplication*>(&host);
}

// Hears what the person does in the window. The knobs come from the main thread. A few plugins break that rule, and the
// worst that follows is a change that is noticed late.
class Plugin::Handler : public U::ImplementsNonDestroyable<U::Directly<IComponentHandler, IComponentHandler2>> {
 public:
  explicit Handler(Plugin& p) : plugin_(p) {}
  tresult PLUGIN_API beginEdit(ParamID) override { plugin_.holding = true; return kResultOk; }
  tresult PLUGIN_API performEdit(ParamID id, ParamValue value) override {
    plugin_.moved[id] = value;
    { std::lock_guard guard(plugin_.turning_); plugin_.forSound_[id] = value; }
    return stir();
  }
  tresult PLUGIN_API endEdit(ParamID) override { plugin_.holding = false; if (plugin_.stirred) plugin_.stirred(); return kResultOk; }
  tresult PLUGIN_API restartComponent(int32 flags) override {
    if (flags & (kReloadComponent | kIoChanged | kLatencyChanged)) plugin_.renewed = true;
    if (flags & kParamValuesChanged) stir();
    return kResultOk;
  }
  tresult PLUGIN_API setDirty(TBool state) override { return state ? stir() : kResultOk; }
  tresult PLUGIN_API requestOpenEditor(FIDString) override { return kNotImplemented; }
  tresult PLUGIN_API startGroupEdit() override { return kResultOk; }
  tresult PLUGIN_API finishGroupEdit() override { return kResultOk; }

 private:
  tresult stir() {
    plugin_.touched = true;
    if (plugin_.stirred) plugin_.stirred();
    return kResultOk;
  }
  Plugin& plugin_;
};

Plugin::Plugin(const std::string& path, const std::string& uid) : uid_(uid) {
  std::string why;
  module_ = VST3::Hosting::Module::create(path, why);
  if (!module_) throw Error("could not load " + path + ": " + why);
  auto& factory = module_->getFactory();
  factory.setHostContext(hostContext());
  bool found = false;
  for (auto& c : factory.classInfos())
    if (c.category() == kVstAudioEffectClass && c.ID().toString() == uid) id_ = c.ID(), name_ = c.name(), found = true;
  if (!found) throw Error(path + " no longer holds this plugin");

  component_ = factory.createInstance<IComponent>(id_);
  if (!component_ || component_->initialize(hostContext()) != kResultOk) throw Error(name_ + " did not start");
  processor_ = U::cast<IAudioProcessor>(component_);
  if (!processor_) throw Error(name_ + " makes no sound");
  controller_ = U::cast<IEditController>(component_);
  single_ = bool(controller_);
  TUID other;
  if (!single_ && component_->getControllerClassId(other) == kResultTrue) {
    controller_ = factory.createInstance<IEditController>(VST3::UID(other));
    if (controller_ && controller_->initialize(hostContext()) != kResultOk) controller_ = nullptr;
  }
  if (controller_) {
    handler_ = owned(new Handler(*this));
    controller_->setComponentHandler(handler_);
    if (!single_) {
      componentSide_ = U::cast<IConnectionPoint>(component_), controllerSide_ = U::cast<IConnectionPoint>(controller_);
      if (componentSide_ && controllerSide_) componentSide_->connect(controllerSide_), controllerSide_->connect(componentSide_);
      else componentSide_ = controllerSide_ = nullptr;
      MemoryStream s;
      if (component_->getState(&s) == kResultOk) s.seek(0, IBStream::kIBSeekSet, nullptr), controller_->setComponentState(&s);
    }
  }
  prepare();
  start();
  first_ = state();
}

Plugin::~Plugin() {
  stop();
  if (controller_) controller_->setComponentHandler(nullptr);
  if (componentSide_) componentSide_->disconnect(controllerSide_), controllerSide_->disconnect(componentSide_);
  componentSide_ = controllerSide_ = nullptr;
  if (controller_ && !single_) controller_->terminate();
  controller_ = nullptr, processor_ = nullptr;
  if (component_) component_->terminate();
  component_ = nullptr;
}

// Stereo in the main buses, whatever the plugin has in the others, and only the main ones switched on.
void Plugin::prepare() {
  processor_->canProcessSampleSize(kSample32);
  auto arrangements = [&](BusDirection d) {
    std::vector<SpeakerArrangement> all(size_t(std::max<int32>(0, component_->getBusCount(kAudio, d))), SpeakerArr::kStereo);
    for (size_t i = 1; i < all.size(); ++i) processor_->getBusArrangement(d, int32(i), all[i]);
    return all;
  };
  auto in = arrangements(kInput), out = arrangements(kOutput);
  if (out.empty()) throw Error(name_ + " has no sound output");
  processor_->setBusArrangements(in.data(), int32(in.size()), out.data(), int32(out.size()));  // a refusal keeps its own
  for (auto d : { kInput, kOutput })
    for (int32 i = 0, n = component_->getBusCount(kAudio, d); i < n; ++i) component_->activateBus(kAudio, d, i, i == 0);
  hearsNotes_ = component_->getBusCount(kEvent, kInput) > 0;
  if (hearsNotes_) component_->activateBus(kEvent, kInput, 0, true);
  int32 mode = live_ ? kRealtime : kOffline, block = live_ ? kLiveBlock : kBlock;  // offline, a sampler waits for its disk
  ProcessSetup setup { mode, kSample32, block, double(kRate) };
  if (processor_->setupProcessing(setup) == kResultFalse) throw Error(name_ + " can't work at 48 kHz");
  data_.unprepare();
  data_.prepare(*component_, block, kSample32);
  data_.processMode = mode;
}

void Plugin::start() {
  if (running_) return;
  component_->setActive(true);
  latency_ = int(std::min<uint32>(processor_->getLatencySamples(), 10 * kRate));
  processor_->setProcessing(true);
  running_ = true;
}
void Plugin::stop() {
  if (!running_) return;
  processor_->setProcessing(false);
  component_->setActive(false);
  running_ = false;
}
void Plugin::restart() {
  stop();
  if (renewed) prepare(), renewed = false;
  start();
}
void Plugin::live(bool on) {
  if (on == live_) return;
  live_ = on, renewed = true;
  restart();
}

std::optional<ParamID> Plugin::controller(int number, int channel) const {
  ParamID id = kNoParamId;
  auto map = U::cast<IMidiMapping>(controller_);
  if (map && map->getMidiControllerAssignment(0, int16(channel), CtrlNumber(number), id) == kResultTrue && id != kNoParamId) return id;
  return {};
}

Json Plugin::describe() {
  Json out = Json::array();
  if (!controller_) return out;
  std::map<UnitID, std::string> units;
  if (auto info = U::cast<IUnitInfo>(controller_))
    for (int32 i = 0, n = info->getUnitCount(); i < n; ++i) {
      UnitInfo u {};
      if (info->getUnitInfo(i, u) == kResultTrue && u.id != kRootUnitId) units[u.id] = plain(u.name);
    }
  std::set<ParamID> midi;  // some plugins add a hidden parameter for each MIDI control of each channel
  for (int channel = 0; channel < 16; ++channel)
    for (int number = 0; number < kCountCtrlNumber; ++number) if (auto id = controller(number, channel)) midi.insert(*id);
  for (int32 i = 0, n = controller_->getParameterCount(); i < n; ++i) {
    ParameterInfo p {};
    if (controller_->getParameterInfo(i, p) != kResultTrue || !(p.flags & ParameterInfo::kCanAutomate) || p.flags & (ParameterInfo::kIsReadOnly | ParameterInfo::kIsHidden)) continue;
    auto name = plain(p.title);
    if (midi.count(p.id) && (name.find("MIDI") != std::string::npos || name.empty())) continue;
    Json j { { "id", std::to_string(p.id) }, { "name", name }, { "initial", p.defaultNormalizedValue }, { "value", controller_->getParamNormalized(p.id) } };
    if (p.units[0]) j["unit"] = plain(p.units);
    if (auto u = units.find(p.unitId); u != units.end()) j["group"] = u->second;
    if (p.stepCount > 0) j["steps"] = p.stepCount;
    int shown = p.stepCount > 0 && p.stepCount <= 32 ? p.stepCount : 4;  // how a few of its values read
    for (int s = 0; s <= shown; ++s) {
      String128 words {};
      double value = double(s) / shown;
      if (controller_->getParamStringByValue(p.id, value, words) == kResultTrue) j["reads"].push_back(plain(words));
    }
    if (j.contains("reads") && int(j["reads"].size()) != shown + 1) j.erase("reads");
    out.push_back(std::move(j));
  }
  return out;
}

std::string Plugin::state() {
  MemoryStream s;
  if (!PresetFile::savePreset(&s, FUID::fromTUID(id_.data()), component_, controller_)) return {};  // it keeps no settings
  return { s.getData(), size_t(s.getSize()) };
}

void Plugin::state(const std::string& preset) {
  auto& from = preset.empty() ? first_ : preset;
  if (!from.empty()) {
    MemoryStream s(const_cast<char*>(from.data()), TSize(from.size()));
    if (!PresetFile::loadPreset(&s, FUID::fromTUID(id_.data()), component_, controller_)) throw Error(name_ + " did not accept its saved settings");
  }
  moved.clear(), touched = false;
  std::lock_guard guard(turning_);
  forSound_.clear();
}

void Plugin::show(ParamID id, double value) { if (controller_) controller_->setParamNormalized(id, value); }

void Plugin::change(ParamID id, int offset, double value) {
  int32 index = 0;
  if (auto* queue = changes.addParameterData(id, index)) queue->addPoint(offset, std::clamp(value, 0.0, 1.0), index);
}

void Plugin::process(float* left, float* right, ProcessContext& context, int samples) {
  data_.numSamples = samples;
  data_.processContext = &context;
  data_.inputEvents = &events, data_.inputParameterChanges = &changes;
  data_.outputParameterChanges = &answers_, data_.outputEvents = nullptr;
  auto clear = [samples](AudioBusBuffers* buses, int32 count) {
    for (int32 b = 0; b < count; ++b) {
      buses[b].silenceFlags = 0;
      for (int32 c = 0; c < buses[b].numChannels; ++c) std::fill_n(buses[b].channelBuffers32[c], samples, 0.f);
    }
  };
  clear(data_.inputs, data_.numInputs), clear(data_.outputs, data_.numOutputs);
  if (data_.numInputs > 0 && data_.inputs[0].numChannels > 0) {
    auto& in = data_.inputs[0];
    if (in.numChannels == 1) for (int i = 0; i < samples; ++i) in.channelBuffers32[0][i] = (left[i] + right[i]) / 2;
    else std::copy_n(left, samples, in.channelBuffers32[0]), std::copy_n(right, samples, in.channelBuffers32[1]);
  }
  processor_->process(data_);
  events.clear(), changes.clearQueue(), answers_.clearQueue();
  if (data_.numOutputs > 0 && data_.outputs[0].numChannels > 0) {
    auto& out = data_.outputs[0];
    std::copy_n(out.channelBuffers32[0], samples, left), std::copy_n(out.channelBuffers32[out.numChannels > 1 ? 1 : 0], samples, right);
    for (int i = 0; i < samples; ++i) {  // a broken number would spread to the whole mix
      if (!std::isfinite(left[i])) left[i] = 0;
      if (!std::isfinite(right[i])) right[i] = 0;
    }
  }
}

void Plugin::takeTurned() {
  std::lock_guard guard(turning_);
  for (auto& [id, value] : forSound_) change(id, 0, value);
  forSound_.clear();
}

void Plugin::settle() {
  if (live_) return;
  takeTurned();
  if (!changes.getParameterCount()) return;
  float l[kBlock] {}, r[kBlock] {};
  ProcessContext context {};
  context.sampleRate = kRate, context.tempo = 120, context.state = ProcessContext::kTempoValid;
  process(l, r, context);
}

IPtr<IPlugView> Plugin::view() { return controller_ ? owned(controller_->createView(ViewType::kEditor)) : nullptr; }

}  // namespace offscreen
