// An instrument whose output is easy to predict: while a note is held, every sample is velocity * level + cents / 1000.
// It arrives 100 samples late, and says so. Its "Trouble" knob makes it crash at 1 and hang at 0.5, and its window
// turns the level to 0.25 as soon as it opens.
#include <chrono>
#include <cstdlib>
#include <thread>
#include <vector>
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include "public.sdk/source/common/pluginview.h"
#include "public.sdk/source/main/pluginfactory.h"
#include "public.sdk/source/vst/vstsinglecomponenteffect.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {

enum { kLevel = 48, kTrouble = 7, kMod = 1001 };
constexpr int kDelay = 100;

double chosen = -1;  // a level that nobody was told of, as when a preset is chosen in some plugins

class Face : public EditorView {
 public:
  explicit Face(EditController* c) : EditorView(c) { rect = { 0, 0, 300, 200 }; }
  tresult PLUGIN_API isPlatformTypeSupported(FIDString) override { return kResultTrue; }
  tresult PLUGIN_API onFocus(TBool on) override { if (!on) chosen = 0.75; return kResultOk; }
  void attachedToParent() override {
    EditorView::attachedToParent();
    auto* c = getController();
    c->setParamNormalized(kLevel, 0.25), c->beginEdit(kLevel), c->performEdit(kLevel, 0.25), c->endEdit(kLevel);
  }
};

class TestTone : public SingleComponentEffect, public IMidiMapping {
 public:
  static FUnknown* make(void*) { return static_cast<IAudioProcessor*>(new TestTone); }
  static const FUID id;

  tresult PLUGIN_API initialize(FUnknown* context) override {
    if (auto* slow = std::getenv("OFFSCREEN_TEST_SLOW")) std::this_thread::sleep_for(std::chrono::seconds(std::atoi(slow)));
    auto r = SingleComponentEffect::initialize(context);
    addAudioOutput(STR16("Out"), SpeakerArr::kStereo), addEventInput(STR16("Notes"));
    parameters.addParameter(STR16("Level"), STR16("dB"), 0, 1, ParameterInfo::kCanAutomate, kLevel);
    parameters.addParameter(STR16("Trouble"), nullptr, 0, 0, ParameterInfo::kCanAutomate, kTrouble);
    parameters.addParameter(STR16("Mod"), nullptr, 0, 0, ParameterInfo::kCanAutomate, kMod);
    return r;
  }
  tresult PLUGIN_API setActive(TBool on) override { held_ = 0, late_.assign(kDelay, 0.f); return SingleComponentEffect::setActive(on); }
  uint32 PLUGIN_API getLatencySamples() override { return kDelay; }
  tresult PLUGIN_API getState(IBStream* s) override { if (chosen >= 0) level_ = chosen, chosen = -1; return s->write(&level_, 8, nullptr); }
  tresult PLUGIN_API setState(IBStream* s) override {
    double x;
    int32 got = 0;
    if (s->read(&x, 8, &got) != kResultOk || got != 8) return kResultFalse;
    level_ = x, setParamNormalized(kLevel, x);
    return kResultOk;
  }
  tresult PLUGIN_API getMidiControllerAssignment(int32, int16, CtrlNumber n, ParamID& p) override { p = kMod; return n == 1 ? kResultTrue : kResultFalse; }
  IPlugView* PLUGIN_API createView(FIDString) override { return new Face(this); }

  tresult PLUGIN_API process(ProcessData& d) override {
    std::vector<std::pair<int, double>> levels;
    if (auto* changes = d.inputParameterChanges)
      for (int32 i = 0; i < changes->getParameterCount(); ++i) {
        auto* q = changes->getParameterData(i);
        for (int32 k = 0; k < q->getPointCount(); ++k) {
          int32 at;
          double v;
          q->getPoint(k, at, v);
          if (q->getParameterId() == kLevel) levels.push_back({ at, v });
          if (q->getParameterId() == kTrouble && v > 0.9) std::abort();
          if (q->getParameterId() == kTrouble && v > 0.4) std::this_thread::sleep_for(std::chrono::hours(1));
        }
      }
    size_t next = 0;
    int32 event = 0, before = -1;
    for (int32 i = 0; i < d.numSamples; ++i) {
      if (next < levels.size()) {           // straight lines between the points
        auto [at, v] = levels[next];
        if (i >= at) level_ = v, before = at, ++next;
        else level_ += (v - level_) / (at - i + 1);
      }
      (void)before;
      Event e;
      while (d.inputEvents && event < d.inputEvents->getEventCount() && d.inputEvents->getEvent(event, e) == kResultOk && e.sampleOffset <= i) {
        if (e.type == Event::kNoteOnEvent) held_ += e.noteOn.velocity, cents_ = e.noteOn.tuning, last_ = e.noteOn.velocity;
        if (e.type == Event::kNoteOffEvent) held_ -= last_;
        ++event;
      }
      late_.push_back(held_ > 1e-6 ? float(held_ * level_ + cents_ / 1000) : 0.f);
      for (int c = 0; c < 2; ++c) d.outputs[0].channelBuffers32[c][i] = late_[size_t(i)];
    }
    late_.erase(late_.begin(), late_.begin() + d.numSamples);
    return kResultOk;
  }

  OBJ_METHODS(TestTone, SingleComponentEffect)
  tresult PLUGIN_API queryInterface(const TUID iid, void** obj) override {
    QUERY_INTERFACE(iid, obj, IMidiMapping::iid, IMidiMapping)
    return SingleComponentEffect::queryInterface(iid, obj);
  }
  REFCOUNT_METHODS(SingleComponentEffect)

 private:
  double level_ = 1, held_ = 0, last_ = 0, cents_ = 0;
  std::vector<float> late_;
};
const FUID TestTone::id(0x0FF5C4EE, 0x00000000, 0x00000000, 0x00000001);

}  // namespace

BEGIN_FACTORY_DEF("Offscreen", "", "")
  DEF_CLASS2(INLINE_UID_FROM_FUID(TestTone::id), PClassInfo::kManyInstances, kVstAudioEffectClass, "Test Tone", 0, PlugType::kInstrumentSynth, "1.0", kVstVersionString, TestTone::make)
END_FACTORY
