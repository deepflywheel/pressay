---
title: Build and run Pressay on Android
description: Build Pressay Dev, launch it in an Android emulator, and connect it to the local API.
sidebar:
  label: Android
---

:::note[Verification scope]
Verified on December 3, 2026 from public commit `6b39250` on a physical OnePlus PJF110 running Android 16: Debug build, local sign-in, dictation, and insertion into another app's text field. The emulator flow is pending verification.
:::

Build the Android development app and its input method from the public repository.

## Prerequisites

Install Git, Node.js 26.14.0 or later, pnpm 11.29.0, Python 3, Make, and Docker with Compose for the local API. The native Android build also requires JDK 17 or 21, Android SDK Platform 36, Build Tools 36.0.0, NDK 27.1.12297006, CMake, and Ninja. Set `JAVA_HOME` and `ANDROID_HOME` to your installations. Create and boot an Android virtual device in Android Studio Device Manager.

## Build and run

1. **Build the mobile workspace dependencies** from the repository root after installing from the lockfile.

   ```sh
   pnpm --filter '@pressay/mobile^...' --sort --if-present run build
   ```

2. **Start the local API and Metro in separate terminals.** Keep both running. Verify that `/readyz` returns HTTP 200 on the host before launching the emulator app.

   ```sh
   pnpm run dev:server
   ```

   ```sh
   pnpm run dev:mobile
   ```

3. **Build and launch Pressay Dev.** Confirm that `adb devices` lists your emulator. The build compiles native dependencies on its first run.

   ```sh
   pnpm run dev:mobile:android -- --no-packager
   ```

## Connect to the API

The emulator reaches the host API at `http://10.0.2.2:10040`. In Pressay Dev, request a sign-in code with a test email address. The default local mail sink prints the code in the API terminal next to `[DF MAIL SINK]`. Enter the code to continue to onboarding.

If the app cannot load JavaScript, check Metro on port `8081` from the same checkout. If Metro reports that a `@pressay/*` package's `dist/index.js` is missing, run step 1, then restart Metro with `pnpm --filter @pressay/mobile run start --reset-cache`. Metro keeps reporting the missing file until its cache is reset. For sign-in problems, check [shared troubleshooting](../troubleshooting/).

## Physical device

Connect the device over USB with USB debugging enabled and confirm that `adb devices` lists it. `pnpm run dev:mobile:android` maps the API port with `adb reverse tcp:10040 tcp:10040`, and the Debug app reaches the API at `http://127.0.0.1:10040` on the device. The React Native CLI maps Metro's port.

When you build in WSL and the device is attached to Windows, WSL does not see the device. Build the APK in WSL from `apps/mobile/android` with `./gradlew :app:assembleDebug`, then use the Windows `adb` to install it with `adb install -r` and to set `adb reverse tcp:8081 tcp:8081` and `adb reverse tcp:10040 tcp:10040`. If a port is already taken on the host, run Metro or the API on another port and map the device's default port to it, for example `adb reverse tcp:8081 tcp:8082`.

After sign-in, onboarding asks you to switch to the Pressay Dev keyboard and offers a dictation practice field. Grant microphone access when prompted.
