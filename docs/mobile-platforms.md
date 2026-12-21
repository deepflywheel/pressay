# Mobile platforms

`apps/mobile` ships one product on three platforms: iOS and Android through
React Native (RN), and HarmonyOS through React Native for OpenHarmony (RNOH).
This document defines which code is shared, which code each platform owns,
and how contract values reach code that cannot import `@pressay/contracts`.

## Code layers

| Layer                          | Location                                                                                                    | Runs on                                                         |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Shared TypeScript packages     | `packages/*` (`@pressay/contracts`, `@pressay/local-storage`, ...)                                          | All three, through Metro                                        |
| Shared RN app                  | `apps/mobile/src`, `index.js`                                                                               | iOS, Android, HarmonyOS                                         |
| Shared RN keyboard UI          | `apps/mobile/index.keyboard.js`, `src/keyboard/KeyboardApp.tsx`                                             | iOS Keyboard Extension, Android IME and HarmonyOS IME (`RNApp`) |
| Shared C/C++                   | `apps/mobile/audio/codec` (Opus), `apps/mobile/ime/cpp` (librime session core)                              | Android (JNI), iOS (bridging header), HarmonyOS (NAPI)          |
| iOS native                     | `apps/mobile/ios` (Swift: host modules, Keyboard Extension)                                                 | iOS                                                             |
| Android native                 | `apps/mobile/android` (Kotlin: host modules, `PressayKeyboardService`, `PressayVoiceClient`)                | Android                                                         |
| HarmonyOS native               | `apps/mobile/harmony/entry/src/main/ets` (ArkTS: IME controller, voice session, recorder, storage, modules) | HarmonyOS                                                       |
| HarmonyOS JS substitutes       | `apps/mobile/harmony/js-stubs`, `harmony/js-polyfills`, `metro.harmony.config.js`                           | HarmonyOS bundle only                                           |
| Generated native contract copy | `*.generated.{swift,kt,h}` and `harmony/entry/src/main/ets/generated/*.generated.ts`                        | The matching native layer                                       |

The three native layers are independent ports of the same behavior. The
HarmonyOS ArkTS layer is a port of the Android Kotlin layer, not a wrapper
around it, so every Android fix to a native behavior needs a matching ArkTS
change (see [HarmonyOS parity](#harmonyos-parity)).

## Where new code goes

Decide in this order and stop at the first rule that applies:

1. **A wire or product fact** (endpoint, message type, error code, run phase,
   budget, duration limit, design color): define it once in
   `packages/contracts` or the design tokens. Native layers receive it through
   `apps/mobile/scripts/generate-native-sources.mjs`; never hand-copy the
   value into Swift, Kotlin or ArkTS.
2. **Logic that has no system dependency** (parsing, policies, state
   machines, formatting): put it in `packages/` or `apps/mobile/src` so all
   three platforms run the same code. If the keyboard needs it, prefer the RN
   keyboard UI or the shared C/C++ core over three native ports.
3. **UI**: `apps/mobile/src` (host app) or `src/keyboard` (shared
   keyboard surface). The iOS Keyboard Extension hosts that surface in Swift
   and supplies the system keyboard material and input mode selector.
4. **System access** (audio session, IME lifecycle, permissions, files,
   background work): the native layer of each platform, behind the typed
   bridge in `src/native/mobile-runtime.ts`. Add it to every platform the
   feature ships on in the same change, or record the gap in the parity list
   below.
5. **A platform difference in shared RN code**: branch on the helpers in
   `src/native/platform.ts` (`IS_HARMONY`, `KEYBOARD_PLATFORM`). Do not treat
   `Platform.OS === 'android'` as covering HarmonyOS; RNOH reports
   `'harmony'`.
6. **A third-party RN library without a HarmonyOS implementation**: map it in
   `metro.harmony.config.js` to a stub under `harmony/js-stubs` and list the
   behavior change under [JS substitutes](#harmonyos-js-substitutes).

## Contract values in native code

`pnpm --filter @pressay/mobile generate:native-sources` writes these copies from the
contract package generators (`packages/contracts/scripts/generate-run-phase.mjs`
and `generate-error-action.mjs`):

| Contract fact                                  | iOS (Swift)                                              | Android (Kotlin)                                        | HarmonyOS (ArkTS)                                           | C                                          |
| ---------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------ |
| Run phases and transitions                     | `PressayRunPhase.generated.swift`                        | `PressayRunPhase.generated.kt`                          | `generated/PressayRunPhase.generated.ts`                    |                                            |
| Speech ticket, fallback and continuity budgets | same file                                                | same file                                               | same file                                                   |                                            |
| Recording duration limits                      | same file                                                | same file                                               | same file (`SPEECH_TIMING`)                                 | `audio/codec/recording-limits.generated.h` |
| Command limits (UTF-16 lengths, wait limit)    | not needed: the host app's TypeScript reads the contract | `PressayRunPhase.generated.kt` (`PressayCommandLimits`) | `generated/PressayRunPhase.generated.ts` (`COMMAND_LIMITS`) |                                            |
| Error code → client action                     | `PressayClientAction.generated.swift`                    | `PressayClientAction.generated.kt`                      | `generated/PressayClientAction.generated.ts`                |                                            |
| Design colors                                  | `PressayDesignColors.generated.swift`                    | `PressayDesignColors.generated.kt`                      | not needed: the keyboard UI is RN                           |                                            |

Verification:

- `apps/mobile/tests/generated/run-phase-native.test.ts` and
  `apps/mobile/tests/contracts/harmony-projection.test.ts` fail when a
  committed copy differs from the generator.
- `harmony-projection.test.ts` also fails when hand-written ArkTS redeclares a
  generated name or hard-codes a recording duration limit, and checks that
  every wire path, WS message type and error code in the ArkTS layer is
  defined by the contract documents.
- `contracts.conformance.json` registers `apps/mobile/harmony` as a client
  projection; `tests/server/contract-registry.test.ts` requires the entry.

## Building a HarmonyOS debug HAP

The PR check runs `node apps/mobile/scripts/verification/test-harmony.mjs` from the workspace
root after building workspace dependencies. It always bundles both entry points. On DevEco hosts
with `DEVECO_SDK_HOME` set, prepare the local profile, Rime data and tools below to also build
the native HAP. Without the SDK, the check reports the HAP as not executed.

For a manual build on Windows with DevEco Studio installed:

1. Build the workspace packages the bundle resolves through `dist`:
   `pnpm --filter "@pressay/mobile^..." run build`.
2. Copy `harmony/build-profile.template.json5` to `harmony/build-profile.json5`
   and fill in the debug signing material. Never commit this file.
3. Provide the librime OHOS artifacts and `rawfile/rime` data. Both are
   prebuilt and ignored by git.
4. From `apps/mobile`, bundle both entries into `rawfile`:
   `pnpm exec react-native bundle-harmony --dev false --config metro.harmony.config.js --entry-file index.js --bundle-output harmony/entry/src/main/resources/rawfile/bundle.harmony.js --assets-dest harmony/entry/src/main/resources/rawfile/assets`,
   then the same command with `--entry-file index.keyboard.js` and
   `--bundle-output .../keyboard.harmony.js`. On a host short of memory, wrap
   the config to set `maxWorkers: 1`.
5. From `apps/mobile/harmony`, with `DEVECO_SDK_HOME`, `JAVA_HOME` and
   DevEco's `node`, `ohpm`, `hvigor` and `jbr` on `PATH`: `ohpm install --all`,
   then
   `hvigorw --mode module -p module=entry@default -p product=default -p buildMode=debug assembleHap --no-daemon`.
   The first native build compiles about a thousand targets. Later
   ArkTS-only builds are incremental and take under a minute.
6. Install with `hdc install -r entry/build/default/outputs/default/entry-default-signed.hap`.

## HarmonyOS keyboard capture

HarmonyOS suspends a hidden input method about 9 seconds after its panel
hides, and kills it if it is still capturing
(`ILLEGAL_AUDIO_CAPTURER_BY_SUSPEND`). Only a UIAbility can hold an
AUDIO_RECORDING continuous task, so the input method cannot keep recording
through a screen lock by itself. Android's equivalent is
`PressayAudioForegroundService`.

The flow, verified on HarmonyOS 6.1:

1. The keyboard opens its own microphone when the press is confirmed.
2. Once that microphone is open, while the keyboard is still visible, the IME writes
   `<runId>.ime.json` and asks the main app to capture
   (`HostCaptureLink.request`):
   - If the main app is in standby (`standby.json` was written in the last
     3 s), the control file is the whole request. Nothing is started and no
     window shows.
   - Otherwise the IME starts `EntryAbility` with
     `pressay.action.KEYBOARD_CAPTURE`. `EntryAbility` moves itself to the
     background, so the user's app and keyboard return in under a second. If
     Pressay itself was in front, it stays.
3. `KeyboardCaptureHost` appends PCM to
   `<data group>/pressay/keyboard-capture/<runId>.pcm`. A started main app
   first enters standby: it requests the continuous task, opens one
   capturer, writes `standby.json` every second, and checks every 100 ms for a
   new running control file. Audio between runs is dropped.
4. The IME closes its own microphone and continues from the matching point of
   the file (`handoffOffset`). From there the voice session runs unchanged:
   safety recording, realtime ASR, refinement and file recovery.
5. The continuous task also keeps the input method process from being
   suspended (suspension is per uid), so a detached run streams and refines
   while the screen is locked. When the keyboard returns, the result goes into
   the field.
6. The IME writes a heartbeat file. The main app ends a run on `stop` or
   `cancel`, when the heartbeat is older than 20 s, or past the run limit;
   standby stays. It leaves standby 5 minutes after the last run, or on a
   microphone interruption, which also ends the run.

User-visible effects and limits:

- Only a dictation that has to start the main app shows the Pressay window,
  for about 0.5 to 0.7 s: the first one, one more than 5 minutes after the
  last, and one after the main app was swiped away or killed.
  `StartOptions.startupVisibility` and `hideStartWindow` only apply on tablets
  and 2-in-1 devices.
- While in standby, up to 5 minutes after the last dictation, the system
  shows the microphone indicator and a silent continuous-task notification,
  even when nothing is being dictated.
- Verified on HarmonyOS 6.1: a standby run picks up in about 0.1 s with no
  audio gap, and it keeps recording through Home, a switch to another app and
  a screen lock.
- The main app cannot be started once the screen is locked: the process is
  reclaimed right after launch. A run locked before the handover completes
  (about 1 s after confirm), or one where the main app could not take over
  within 4 s, stays on the IME microphone. It keeps the 5 s detach grace and
  then stops and lands in History and on the clipboard.
- Command runs do not hand over; they end when the keyboard hides.
- The IME's own microphone cannot replace the handover: with only the
  continuous task held by the main app, a hidden IME is not killed, but about
  half of its audio is lost while the screen is locked.

## HarmonyOS JS substitutes

The HarmonyOS bundle runs the shared RN code with these replacements. Each one
changes behavior, so screens that depend on them must be checked on HarmonyOS.

| Module                             | Replacement                              | Behavior on HarmonyOS                                                                                       |
| ---------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `react-native-purchases`           | `js-stubs/react-native-purchases.js`     | Every purchase call fails as unavailable. There is no in-app purchase channel.                              |
| `react-native-quick-crypto`        | `js-stubs/react-native-quick-crypto.js`  | Throws on load. Dictation context is sealed by the native `ContextSeal.ts` instead.                         |
| `@lodev09/react-native-true-sheet` | `js-stubs/react-native-true-sheet/`      | HeroUI bottom sheets render in an RN `Modal`. Native sheet presentation and drag physics are not available. |
| `react-native-worklets`            | alias to `react-native-worklets-harmony` | Same API, RNOH native port (0.11 runtime).                                                                  |
| `Intl` (global)                    | `js-polyfills/intl.js`                   | Only `DateTimeFormat`, `NumberFormat` and `getCanonicalLocales`. `Segmenter` and `ListFormat` are absent.   |

## HarmonyOS parity

The Google Play host keeps a per-account `play-cancellation.json` containing
only the order ID before acknowledging a purchase start. It removes the marker
before entering Play, or after reporting an explicit cancellation. HarmonyOS
and iOS do not use Google Play and have no such bridge or marker.

Known places where HarmonyOS behaves differently from Android. Remove an item
when it is fixed; add one whenever a change ships on Android without its
ArkTS port.

Native behavior not yet ported from the Android Kotlin layer:

- [ ] Android delegates backspace to the editor's Delete key handling to preserve
      selections and grapheme boundaries. HarmonyOS uses `InputClient.deleteForward(1)`;
      verify selected text and emoji deletion on a device before changing this path.
- [ ] Segmented speech flow (`X-DF-Speech-Flow: segmented`). The ArkTS voice
      session runs the non-segmented flow only.
- [ ] Quota continuation after a run is rejected for quota.
- [ ] Recording duration cues (gentle notice and final countdown,
      `PressayDurationPolicy`).
- [ ] Error handling through the client action table. The ArkTS layer branches
      on error code literals; Android uses `PressayClientAction.forCode`. The
      generated `clientActionForCode` is available.
- [ ] Recorded wire samples. Android and iOS serialize requests through
      `PressayWirePayloads` and golden fixtures in
      `packages/contracts/fixtures/recorded-samples`; ArkTS builds payloads
      inline, so only the path, message type and error code sets are
      reconciled.

- [ ] Acceptance microphone file, input method fallback. Debug builds replace
      captured samples with `acceptance-microphone.wav` from the app's private
      storage when it exists (`AcceptanceMicrophoneFile`). On HarmonyOS the
      host app's own capture and the keyboard capture host have the
      substitute; the input method's own microphone
      (`ImeVoiceSession.openMicrophone`) does not, because its sandbox cannot
      see the app's private files. That microphone records the first 0.2 s or
      so of a dictation before the main app takes over, and a whole command
      run, so `acceptance:harmony` cannot judge command runs. HarmonyOS decides by a
      debuggable installation at run time, not by a compile-time flag.

Places where HarmonyOS reuses the Android shape instead of its own:

- [ ] The IME keyboard model reports `platform: 'android'`
      (`ImeController.buildModel`), so the RN keyboard UI renders Android
      layouts and behavior on HarmonyOS.
- [ ] Onboarding and the permission guide follow the Android input method
      flow and animations (`OnboardingScreen`, `PermissionPages`,
      `ui/permission-guide`).

Library substitutes with reduced behavior are listed in
[HarmonyOS JS substitutes](#harmonyos-js-substitutes).
