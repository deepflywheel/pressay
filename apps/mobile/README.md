# Pressay Mobile

The React Native host app handles the account and voice workflow. The iOS
Keyboard Extension and Android IME deliver the result to the active app.

For HarmonyOS, follow the [Apple silicon emulator and agent workflow](../../docs/mobile-platforms.md#harmonyos-on-apple-silicon).

## Development setup

Install the [workspace prerequisites](../../README.md#build-and-run-locally) and
dependencies from the repository root. For iOS, use macOS with Xcode, an iOS
Simulator runtime, CocoaPods, CMake, and Ninja. For Android, use JDK 17 or 21,
Android SDK 36, Build Tools 36.0.0, and NDK 27.1.12297006. Set `JAVA_HOME` and
`ANDROID_HOME` for your Android installation.

Build the mobile app's workspace dependencies from the repository root. The
desktop development build also prepares these packages.

```sh
pnpm --filter '@pressay/mobile^...' --sort --if-present run build
```

Start the [local API](../../README.md#build-and-run-locally) on port `10040`,
then start Metro in a separate terminal from the repository root.

```sh
pnpm run dev:mobile
```

### iOS simulator on Xcode 27

1. Build the native keyboard dependency and install the Pods from the repository root.

   ```sh
   node apps/mobile/scripts/build-librime.mjs ios
   (cd apps/mobile/ios && pod install)
   ```

   Use plain `pod install` for this setup. On the verified checkout, `pod install --deployment` rejected a stale Podfile checksum. Plain `pod install` refreshed the checksum with the same dependency versions.

2. Open the workspace and select the `PressayMobile` scheme with an iPhone simulator as the run destination. Use **Product > Run**. Xcode builds the Debug app and its keyboard extension, installs them, and opens the simulator in Device Hub. You can also open **Xcode > Open Developer Tool > Device Hub** to add or view a simulator. [Apple's Device Hub guide](https://developer.apple.com/documentation/xcode/managing-your-simulated-and-physical-devices-in-device-hub)

   ```sh
   open apps/mobile/ios/PressayMobile.xcworkspace
   ```

   Use this Xcode workflow on Xcode 27. The checkout's `pnpm run dev:mobile:ios` launcher looks for the standalone `Simulator.app` used by earlier Xcode versions.

3. In Pressay, enter a test email and request a code. Copy the code from `[DF MAIL SINK]` in the API terminal and enter it in the simulator. The app should advance to the privacy introduction. Metro serves JavaScript on port `8081` and the iOS Debug app uses the API at `http://127.0.0.1:10040`.

#### Xcode build scripts cannot find Node or CMake

Xcode's build phases may have a different `PATH` from your terminal. Run
`command -v node cmake ninja` in the terminal to locate your tools. If the build
reports `node: command not found` or `spawnSync cmake ENOENT`, give the build
phases those directories explicitly using the checkout-local files below.

Create `artifacts/mobile/xcode-node` with the following contents. Substitute
your Node directory and the directories containing CMake and Ninja.

```sh
#!/bin/sh
export PATH="/path/to/node/bin:/path/to/native-tools/bin:$PATH"
exec /path/to/node/bin/node "$@"
```

Run `chmod +x artifacts/mobile/xcode-node`. Add this setting to
`apps/mobile/ios/Config/Local.xcconfig`, using the absolute path to the script.
The recording codec build phase reads this setting.

```xcconfig
NODE_BINARY = /path/to/pressay/artifacts/mobile/xcode-node
```

In `apps/mobile/ios/.xcode.env.local`, keep the `NODE_BINARY` entry from
CocoaPods and add the same directories to `PATH`. The keyboard and React Native
build phases read this file.

```sh
export PATH="/path/to/node/bin:/path/to/native-tools/bin:$PATH"
if [ -n "${PODS_ROOT:-}" ]; then
  export HERMES_CLI_PATH="$("$NODE_BINARY" "$PODS_ROOT/../../scripts/hermes-compiler.mjs")"
fi
```

Run the scheme again. The wrapper and these two configuration files are ignored
by Git.

### Earlier Xcode versions and Android

On Xcode installations with `Simulator.app`, start the iOS build with
`pnpm run dev:mobile:ios`. Set `PRESSAY_IOS_SIMULATOR` if you need to select a
simulator other than the script's default. For Android, start an emulator and
run the Android build from the repository root.

```sh
pnpm run dev:mobile:android
```

The clients connect to the development API on port `10040`. The iOS simulator
uses `127.0.0.1`, and the Android emulator uses `10.0.2.2`. Physical iOS devices
use the host in the Metro bundle URL. The Android command configures
`adb reverse` for connected physical devices. To build in WSL for a device
attached to Windows, see the Android guide's
[Physical device](../docs/src/content/docs/en/android.md#physical-device)
section. Official release builds use `https://api.pressay.ai`.

## Checks and builds

Run these commands from the repository root.

```sh
pnpm --filter @pressay/mobile run test:ts
pnpm --filter @pressay/mobile run ios:qa
pnpm --filter @pressay/mobile run android:qa -- --install
```

The iOS QA command builds and launches the host app and Keyboard Extension
in a simulator. The Android QA command builds the QA APK and can install it
on a connected device. The mobile `verify` command also runs native checks
with the corresponding toolchains. Build artifacts are under
`artifacts/mobile/` at the repository root.

Store builds require platform signing credentials. Supply an iOS signing
configuration through `XCODE_XCCONFIG_FILE` or `ios/Config/Local.xcconfig`
and set `DF_PRESSAY_IOS_EXPORT_OPTIONS` to your export configuration. Enable
the App Group for both targets. Android Release uses
`DF_ANDROID_KEYSTORE`, `DF_ANDROID_KEYSTORE_PASSWORD`,
`DF_ANDROID_KEY_ALIAS`, and `DF_ANDROID_KEY_PASSWORD`.
