// HarmonyOS PressayRecordings (RecordingNativeModule in apps/mobile/src/native/mobile-runtime.ts).
//
// Real-time Ogg/Opus encoding reuses apps/mobile/audio/codec directly (the same C implementation as
// Android JNI and iOS) and runs synchronously on the JS thread: the bridge only returns a stable
// failure (null), never native exception text.
//
// Local recording retention (file transcription fallback, recording.md) is not implemented on
// HarmonyOS yet: begin resolves false, so JS does not enable the fallback; list is empty and every
// other operation rejects as "recording unavailable".
#pragma once

#include <ReactCommon/TurboModule.h>
#include <jsi/jsi.h>

#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <string>

namespace rnoh {

class PressayRecordings : public facebook::react::TurboModule {
public:
  explicit PressayRecordings(std::shared_ptr<facebook::react::CallInvoker> jsInvoker);
  ~PressayRecordings() override;

private:
  facebook::jsi::Value openOpus(facebook::jsi::Runtime &rt);
  facebook::jsi::Value writeOpus(facebook::jsi::Runtime &rt, const std::string &id,
                                 const std::string &base64);
  facebook::jsi::Value finishOpus(facebook::jsi::Runtime &rt, const std::string &id);
  bool freeOpus(const std::string &id);

  std::mutex mutex_;
  std::map<std::string, void *> encoders_;
  uint64_t nextId_ = 1;
};

} // namespace rnoh
