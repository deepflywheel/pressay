---
title: Build and run Pressay on Android
description: Build Pressay Dev, launch it in an Android emulator, and connect it to the local API.
sidebar:
  label: Android
---

:::note[Verification scope]
This guide describes the repository’s Android development setup. A complete emulator build and sign-in are pending verification.
:::

Build the Android development app and its input method from the public repository.

## Prerequisites

Install Git, Node.js 24.15 or later, pnpm 11.7.0, Python 3, Make, and Docker with Compose for the local API. The native Android build also requires JDK 17, Android SDK Platform 36, Build Tools 36.0.0, NDK 27.1.12297006, CMake, and Ninja. Set `JAVA_HOME` and `ANDROID_HOME` to your installations. Create and boot an Android virtual device in Android Studio Device Manager.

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
   pnpm run android:mobile -- --no-packager
   ```

## Connect to the API

The emulator reaches the host API at `http://10.0.2.2:10040`. In Pressay Dev, request a sign-in code with a test email address. The default local mail sink prints the code in the API terminal next to `[DF MAIL SINK]`. Enter the code to continue to onboarding.

If the app cannot load JavaScript, check Metro on port `8081` from the same checkout. For sign-in problems, check [shared troubleshooting](../troubleshooting/).
