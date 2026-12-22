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

## HarmonyOS on Apple silicon

Use the [official DevEco Studio download](https://developer.huawei.com/consumer/cn/download/)
for Mac ARM. DevEco Studio 26.0.1.450 includes the native SDK, HDC, OHPM,
Hvigor and Emulator. Keep the project's API target at 26.0.0. Use the full
DevEco path below to avoid picking up Android's emulator on macOS.

Create the phone once in Device Manager or run these commands from a terminal.
Review the SDK and software license prompts at first use. Wait for the phone
to boot and stop it with `pnpm harmony:stop` before a cold start test.

```sh
EMU=/Applications/DevEco-Studio.app/Contents/tools/emulator/Emulator
"$EMU" -install -deviceType phone -osVersion 'HarmonyOS 7.0.0(26.0.0)'
"$EMU" -create PressayPhone -deviceType phone -osVersion 'HarmonyOS 7.0.0(26.0.0)' -screenProfile 'Mate 80' -memory 8 -storage 16
"$EMU" -start PressayPhone -hdcPort 14540
```

Run from the workspace root after installing dependencies. Initialize the local
profile once, without overwriting existing signing settings.

```sh
cp -n apps/mobile/harmony/build-profile.template.json5 apps/mobile/harmony/build-profile.json5
```

The template profile supports unsigned UI smoke tests on the emulator.
For keyboard integration or physical devices, open `apps/mobile/harmony` in DevEco Studio, sign in to
Huawei and generate a debug signature in Project Structure > Signing Configs.
Keep signing files out of Git. The CLI uses
`/Applications/DevEco-Studio.app/Contents` by default. Override `DEVECO_HOME`
with the Contents directory or `DEVECO_SDK_HOME` with the SDK directory for
custom installs. Java and native tool settings stay local to the command.
The word-count build requires Python 3.10 or later. Set `EMSDK_PYTHON` to an
absolute interpreter path if neither `python3` nor `python` meets this requirement.
If Hvigor reports 00303137 for a missing user npm configuration, create an
empty `~/.npmrc` without overwriting any existing settings.

```sh
pnpm harmony:doctor
pnpm harmony:dev
```

The second command builds workspace dependencies, ARM64 librime, the pinyin
schema, both JS bundles and a debug HAP. It boots the emulator if needed,
installs with replacement, starts EntryAbility and runs the smoke check.
Use a dedicated development instance. Installation replaces the installed
build with the same bundle ID. No uninstall or data reset is performed.

| Command suffix after `pnpm harmony:` | Purpose                                                          |
| ------------------------------------ | ---------------------------------------------------------------- |
| `start`, `stop`                      | Boot the named instance and wait for readiness, or stop it       |
| `build`, `install`                   | Build the HAP or install the existing debug output               |
| `test`                               | Launch the installed app and collect evidence without rebuilding |
| `debug`                              | Launch Pressay and enter app debug mode with `aa attach`         |
| `detach`                             | Exit app debug mode with `aa detach`                             |
| `logs`                               | Dump HiLog for the running app PID                               |
| `inspect`, `screenshot`              | Capture the current UI tree or screen separately                 |

The default HDC endpoint is `127.0.0.1:14540`. For concurrent worktrees assign
each a distinct `PRESSAY_HVD` and `PRESSAY_HDC_PORT` (10000–16555). Reserve
the port for that emulator. Commands lock the worktree and port. If interrupted,
check the PID in the reported lock directory before removing a stale lock.
See [Emulator CLI](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-emulator-command-line/)
and [UITest](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/uitest-guidelines/).

### Testing the keyboard in another app

Start the local development API on port 10040. The start command verifies
the emulator's reverse mapping to that port and refuses to replace a conflicting
mapping. An unsigned HAP can show the app UI but cannot establish shared
login state. In DevEco Studio, open Project Structure → Signing Configs and
enable automatic signing and **Associate registered application** for
the Pressay bundle. The default profile can omit the registered data group.
DevEco Studio 26 stores the local override in `harmony/.sign/sign-config.json5`.
Keep that directory private. Rebuild and install before signing in. If HDC
reports 9568332, the installed package has a different signing identity.
Use a fresh emulator or reinstall only on a disposable test device, since
uninstalling erases local data.

On a dedicated test emulator, enable full experience mode only with consent.

```sh
device=127.0.0.1:${PRESSAY_HDC_PORT:-14540}
hdc -t "$device" shell ime -e com.deepflywheel.pressay -f
hdc -t "$device" shell ime -s com.deepflywheel.pressay
hdc -t "$device" shell ime -g
```

Sign in with a development account and use an empty Contacts draft. Capture
the empty field, the recording state and the final text in the host field.
Check the host field via `hdc -t "$device" shell uitest dumpLayout -b com.ohos.contacts`
and compare its text with the expected transcript. Check the PressayIme ASR
diagnostics for a successful result. Use a multiline notes field to capture
the complete sentence. A synthetic PCM feed at the capture callback tests
transcription and insertion only. Label this evidence separately, rebuild
without the fixture and reinstall the normal signed HAP after the test.
Discard the draft without saving it. If the keyboard reports an expired login
immediately after sign-in, check the profile's data-group-ids and the system
log for group directory errors before retrying authentication.

### Reviewing a run

For a signed-out emulator using Simplified Chinese, assert an exact UI text
match in the Pressay window. Use the first command after changes or the
second for a quick check of an existing install.

```sh
PRESSAY_EXPECT_TEXT='登录 Pressay' pnpm harmony:dev
PRESSAY_EXPECT_TEXT='获取验证码' pnpm harmony:test
```

The test checks EntryAbility foreground state, the optional text, a PNG and
a running app PID. The debug package embeds both JS bundles. To set ArkTS
breakpoints, attach DevEco Studio to the app process after `pnpm harmony:debug`.
Use `pnpm harmony:detach` when finished. Editing JS requires a rebuild.

Open the printed `artifacts/mobile/harmony/capture-*` directory. Check
`screen.png` against the expected screen and compare `layout.json` with the
intended controls. Reject blank pages, loading screens, error overlays or
unexpected dialogs. Check `hilog.txt` for crashes and JS errors. Keep evidence
local because it can include user data. The smoke check alone cannot approve
a visual change. For a slow first launch, inspect logs and repeat the capture.
For a boot timeout inspect `artifacts/mobile/harmony/emulator.log`.
Verify microphone handoff, background capture and cross-app insertion on hardware.

Run `node --test apps/mobile/scripts/verification/harmony-cli.test.mjs`
to check the CLI against a temporary HDC fixture without starting a device.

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

On a debug HAP with product model `emulator`, the IME keeps its own microphone
while visible. DevEco 26 with the HarmonyOS 7 image stops the shared virtual
microphone when the IME closes its capturer during handoff. A host loopback
device can exercise foreground dictation and insertion without replacing PCM.
Use hardware for standby, handoff and lock-screen checks. Release builds and
physical devices keep the normal handoff path.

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

Places where HarmonyOS reuses the Android shape instead of its own:

- [ ] The IME keyboard model reports `platform: 'android'`
      (`ImeController.buildModel`), so the RN keyboard UI renders Android
      layouts and behavior on HarmonyOS.
- [ ] Onboarding and the permission guide follow the Android input method
      flow and animations (`OnboardingScreen`, `PermissionPages`,
      `ui/permission-guide`).

Library substitutes with reduced behavior are listed in
[HarmonyOS JS substitutes](#harmonyos-js-substitutes).
