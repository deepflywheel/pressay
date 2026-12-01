# Pressay Mobile

The React Native host app handles the account and voice workflow. The iOS
Keyboard Extension and Android IME deliver the result to the active app.

## Development setup

Install the [workspace prerequisites](../../README.md#quick-start) and
dependencies from the repository root. For iOS, use macOS with Xcode and
CocoaPods. For Android, use JDK 17, Android SDK 36, Build Tools 36.0.0, and
NDK 27.1.12297006. Set `JAVA_HOME` and `ANDROID_HOME` for your installation.

Start the server and Metro in separate terminals from the repository root.

```sh
pnpm run dev:server
pnpm run dev:mobile
```

Start the iOS simulator or Android device build in another terminal.

```sh
pnpm run ios:mobile
pnpm run android:mobile
```

The clients connect to the development API on port `10040`. The iOS simulator
uses `127.0.0.1`, and the Android emulator uses `10.0.2.2`. Physical iOS devices
use the host in the Metro bundle URL. The Android command configures
`adb reverse` for connected physical devices. Official release builds use
`https://api.pressay.ai`.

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
