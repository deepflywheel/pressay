// Pressay HarmonyOS native package: exposes the ArkTS-implemented PressayMobileRuntime to JS.
// The method table must match ets/pressay/PressayMobileRuntimeModule.ts: synchronous methods use
// ARK_METHOD_METADATA, Promise-returning ones use ARK_ASYNC_METHOD_METADATA; the second argument is
// the number of arguments on the JS side.
#pragma once

#include "RNOH/ArkTSTurboModule.h"
#include "RNOH/Package.h"
#include "PressayRecordings.h"

namespace rnoh {

class JSI_EXPORT PressayMobileRuntime : public ArkTSTurboModule {
public:
  PressayMobileRuntime(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_METHOD_METADATA(getConstants, 0),
        ARK_METHOD_METADATA(writeClientPolicy, 1),
        ARK_METHOD_METADATA(readClientPolicy, 0),
        ARK_METHOD_METADATA(dismissClientPolicy, 0),
        ARK_METHOD_METADATA(keyboardVersionRejection, 0),
        ARK_METHOD_METADATA(acknowledgeKeyboardVersionRejection, 1),
        ARK_METHOD_METADATA(addListener, 1),
        ARK_METHOD_METADATA(removeListeners, 1),
        ARK_METHOD_METADATA(sealContext, 2),
        ARK_ASYNC_METHOD_METADATA(checkClientPolicy, 1),
        ARK_ASYNC_METHOD_METADATA(manageAppleSubscriptions, 0),
        ARK_ASYNC_METHOD_METADATA(hasPlaySubscription, 1),
        ARK_ASYNC_METHOD_METADATA(getPurchaseInstallation, 0),
        ARK_ASYNC_METHOD_METADATA(readStore, 1),
        ARK_ASYNC_METHOD_METADATA(writeDevice, 1),
        ARK_ASYNC_METHOD_METADATA(writeAuth, 1),
        ARK_ASYNC_METHOD_METADATA(writeAccount, 2),
        ARK_ASYNC_METHOD_METADATA(writeDictionary, 3),
        ARK_ASYNC_METHOD_METADATA(appendHistory, 2),
        ARK_ASYNC_METHOD_METADATA(replaceHistoryEntry, 2),
        ARK_ASYNC_METHOD_METADATA(pruneHistory, 2),
        ARK_ASYNC_METHOD_METADATA(quarantineFile, 2),
        ARK_ASYNC_METHOD_METADATA(deleteAccountData, 1),
        ARK_ASYNC_METHOD_METADATA(markAccountPendingDeletion, 1),
        ARK_ASYNC_METHOD_METADATA(listPendingAccountDeletions, 0),
        ARK_ASYNC_METHOD_METADATA(clearTransient, 0),
        ARK_ASYNC_METHOD_METADATA(getPlatformInfo, 0),
        ARK_ASYNC_METHOD_METADATA(openKeyboardSettings, 0),
        ARK_ASYNC_METHOD_METADATA(showKeyboardPicker, 0),
        ARK_ASYNC_METHOD_METADATA(currentKeyboard, 0),
        ARK_ASYNC_METHOD_METADATA(setOnboardingCoach, 1),
        ARK_ASYNC_METHOD_METADATA(requestMicrophonePermission, 0),
        ARK_ASYNC_METHOD_METADATA(startAudioCapture, 0),
        ARK_ASYNC_METHOD_METADATA(confirmAudioCapture, 1),
        ARK_ASYNC_METHOD_METADATA(stopAudioCapture, 0),
        ARK_ASYNC_METHOD_METADATA(finishAudioCapture, 0),
        ARK_ASYNC_METHOD_METADATA(completeKeyboardVoiceRequest, 4),
        ARK_ASYNC_METHOD_METADATA(presentKeyboardQuotaNotice, 1),
        ARK_ASYNC_METHOD_METADATA(completeKeyboardQuotaNoticeAck, 1),
        ARK_ASYNC_METHOD_METADATA(updateKeyboardVoiceRequest, 3),
        ARK_ASYNC_METHOD_METADATA(updateKeyboardVoiceTiming, 2),
        ARK_ASYNC_METHOD_METADATA(updateKeyboardVoiceLive, 2),
        ARK_ASYNC_METHOD_METADATA(countWords, 1),
        ARK_ASYNC_METHOD_METADATA(saveCommunityCode, 1),
        ARK_ASYNC_METHOD_METADATA(copyText, 1),
        ARK_ASYNC_METHOD_METADATA(shareText, 2),
        ARK_ASYNC_METHOD_METADATA(createOAuthSecrets, 0),
        ARK_ASYNC_METHOD_METADATA(openBrowserSignIn, 2),
        ARK_ASYNC_METHOD_METADATA(httpRequest, 5),
    };
  }
};

// Action surface of the keyboard UI (src/keyboard/bridge.ts `KeyboardHost`): only used by the RN
// instance in the input method process. Actions return nothing and are dispatched to the UI thread
// in arrival order (same as Android `onMain`), without blocking the JS thread.
class JSI_EXPORT PressayKeyboardHost : public ArkTSTurboModule {
public:
  PressayKeyboardHost(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_SCHEDULE_METHOD_METADATA(ready, 0),
        ARK_SCHEDULE_METHOD_METADATA(insertText, 1),
        ARK_SCHEDULE_METHOD_METADATA(setComposition, 1),
        ARK_SCHEDULE_METHOD_METADATA(deleteBackward, 0),
        ARK_SCHEDULE_METHOD_METADATA(performReturn, 0),
        ARK_SCHEDULE_METHOD_METADATA(selectKeyboard, 1),
        ARK_SCHEDULE_METHOD_METADATA(advanceInputMode, 0),
        ARK_SCHEDULE_METHOD_METADATA(openKeyboardSettings, 0),
        ARK_SCHEDULE_METHOD_METADATA(openTranslationSettings, 0),
        ARK_SCHEDULE_METHOD_METADATA(voicePressIn, 1),
        ARK_SCHEDULE_METHOD_METADATA(voicePressOut, 2),
        ARK_SCHEDULE_METHOD_METADATA(voiceTranslate, 2),
        ARK_SCHEDULE_METHOD_METADATA(commandPressIn, 1),
        ARK_SCHEDULE_METHOD_METADATA(commandPressOut, 2),
        ARK_SCHEDULE_METHOD_METADATA(commandRange, 2),
        ARK_SCHEDULE_METHOD_METADATA(abortRun, 0),
        ARK_SCHEDULE_METHOD_METADATA(undoDictation, 0),
        ARK_SCHEDULE_METHOD_METADATA(redoDictation, 0),
        ARK_SCHEDULE_METHOD_METADATA(dismissVersionNotice, 1),
        ARK_SCHEDULE_METHOD_METADATA(noticeVisibility, 2),
        ARK_SCHEDULE_METHOD_METADATA(noticeAction, 1),
        ARK_SCHEDULE_METHOD_METADATA(haptic, 0),
        ARK_SCHEDULE_METHOD_METADATA(setGlobeFrame, 4),
        ARK_SCHEDULE_METHOD_METADATA(markSwitchTutorialSeen, 0),
        ARK_SCHEDULE_METHOD_METADATA(log, 1),
        ARK_SCHEDULE_METHOD_METADATA(addListener, 1),
        ARK_SCHEDULE_METHOD_METADATA(removeListeners, 1),
    };
  }
};

// Input method engine session (mobile-keyboard.md, "Input method engine"); returns raw JSON
// snapshot text.
class JSI_EXPORT PressayIme : public ArkTSTurboModule {
public:
  PressayIme(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_ASYNC_METHOD_METADATA(open, 1),      ARK_ASYNC_METHOD_METADATA(close, 0),
        ARK_ASYNC_METHOD_METADATA(type, 1),      ARK_ASYNC_METHOD_METADATA(backspace, 0),
        ARK_ASYNC_METHOD_METADATA(confirm, 0),   ARK_ASYNC_METHOD_METADATA(select, 1),
        ARK_ASYNC_METHOD_METADATA(commitRaw, 0), ARK_ASYNC_METHOD_METADATA(changePage, 1),
        ARK_ASYNC_METHOD_METADATA(clear, 0),
    };
  }
};

// File side of the recordings module (ets/pressay/PressayRecordingStoreModule.ts). The synchronous Opus
// encoder stays in the C++ PressayRecordings module; JS joins the two on HarmonyOS.
class JSI_EXPORT PressayRecordingStore : public ArkTSTurboModule {
public:
  PressayRecordingStore(const ArkTSTurboModule::Context ctx, const std::string name)
      : ArkTSTurboModule(ctx, name) {
    methodMap_ = {
        ARK_ASYNC_METHOD_METADATA(begin, 3),          ARK_ASYNC_METHOD_METADATA(beginTransient, 3),
        ARK_ASYNC_METHOD_METADATA(discardTransient, 1), ARK_ASYNC_METHOD_METADATA(seal, 2),
        ARK_ASYNC_METHOD_METADATA(list, 0),           ARK_ASYNC_METHOD_METADATA(update, 3),
        ARK_ASYNC_METHOD_METADATA(remove, 1),         ARK_ASYNC_METHOD_METADATA(upload, 5),
        ARK_ASYNC_METHOD_METADATA(cancel, 1),         ARK_ASYNC_METHOD_METADATA(audioBytes, 1),
        ARK_ASYNC_METHOD_METADATA(uploadFeedback, 4),
    };
  }
};

class PressayTurboModuleFactoryDelegate : public TurboModuleFactoryDelegate {
public:
  SharedTurboModule createTurboModule(Context ctx, const std::string &name) const override {
    if (name == "PressayMobileRuntime") {
      return std::make_shared<PressayMobileRuntime>(ctx, name);
    }
    if (name == "PressayKeyboardHost") {
      return std::make_shared<PressayKeyboardHost>(ctx, name);
    }
    if (name == "PressayIme") {
      return std::make_shared<PressayIme>(ctx, name);
    }
    if (name == "PressayRecordingStore") {
      return std::make_shared<PressayRecordingStore>(ctx, name);
    }
    if (name == "PressayRecordings") {
      return std::make_shared<PressayRecordings>(ctx.jsInvoker);
    }
    return nullptr;
  }
};

class PressayPackage : public Package {
public:
  explicit PressayPackage(Package::Context ctx) : Package(ctx) {}

  std::unique_ptr<TurboModuleFactoryDelegate> createTurboModuleFactoryDelegate() override {
    return std::make_unique<PressayTurboModuleFactoryDelegate>();
  }
};

} // namespace rnoh
