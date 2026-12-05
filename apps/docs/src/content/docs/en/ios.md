---
title: Build and run Pressay on iOS
description: Build the iOS app and keyboard extension with Xcode 27, run them in Device Hub or on an iPhone, and dictate through your local Pressay API.
sidebar:
  label: iOS
---

Build the Pressay Debug app and keyboard extension from the public repository. Run them on an iPhone simulator to check sign-in, or on a physical iPhone to dictate through your local API.

## Prerequisites

- A Mac with Xcode 27 and an installed iOS Simulator runtime.
- Git, Node.js 26.14.0 or later, and pnpm 11.29.0.
- CocoaPods, Python 3, CMake, Make, and Ninja available on your terminal's `PATH`.
- A running Docker engine with Docker Compose for local PostgreSQL.

## Build and run

1. Clone Pressay and build the mobile app's workspace dependencies. Run the commands below from the repository root after cloning.

   ```sh
   git clone https://github.com/deepflywheel/pressay.git
   cd pressay
   pnpm install --frozen-lockfile
   pnpm --filter '@pressay/mobile^...' --sort --if-present run build
   ```

2. Start the API. This also starts the checkout's PostgreSQL container. Leave the API running and check readiness from another terminal.

   ```sh
   pnpm run dev:server
   ```

   ```sh
   curl --fail http://127.0.0.1:10040/livez
   curl --fail http://127.0.0.1:10040/readyz
   ```

3. Start Metro in its own terminal and keep it running. Metro serves the app's JavaScript on port `8081`.

   ```sh
   pnpm run dev:mobile
   ```

4. In another terminal, build `librime`, install the Pods, and open the workspace.

   ```sh
   node apps/mobile/scripts/build-librime.mjs ios
   (cd apps/mobile/ios && pod install)
   open apps/mobile/ios/PressayMobile.xcworkspace
   ```

5. In Xcode, select the **PressayMobile** scheme and an iPhone simulator. Choose **Product > Run**. Xcode builds and installs the Debug app and keyboard extension, then opens the simulator in Device Hub. To add a simulator, open **Xcode > Open Developer Tool > Device Hub**. [Apple's Device Hub guide](https://developer.apple.com/documentation/xcode/managing-your-simulated-and-physical-devices-in-device-hub)

## Verify local sign-in

1. In Pressay, enter a test address such as `pressay-ios@example.com` and request a code.
2. Find the code next to `[DF MAIL SINK]` in the API terminal. The default development mail sink prints the code there.
3. Enter the code in the simulator and sign in. The app should show the privacy introduction. The Debug client connects to `http://127.0.0.1:10040`.

The public checkout at `755f6fa` was verified with Xcode 27.2, CocoaPods 1.17.0, and an iPhone 17 Pro simulator on iOS 26.5. Both API health checks, code request, session creation, and `GET /api/v1/me` returned HTTP 200. This check covers the Debug build, launch, and sign-in.

## Run on a physical iPhone

A Debug build on a device reaches Metro and the API over your local network. Keep the iPhone and the Mac on the same network, and complete steps 1 to 4 under [Build and run](#build-and-run) first.

1. **Let the API accept connections from the network.** The API listens on `127.0.0.1` by default, which the iPhone cannot reach. Add `HOST=0.0.0.0` to `.env.local` at the repository root and restart `pnpm run dev:server`. Use your Mac's LAN address to check it, for example `curl --fail http://192.168.1.20:10040/readyz`. Only do this on a network you trust.

2. **Set a signing team.** The project reads its team from `DF_DEVELOPMENT_TEAM`, which the repository does not set. Add it to `apps/mobile/ios/Config/Local.xcconfig`. This file is untracked and overrides the shared configuration.

   ```text
   DF_DEVELOPMENT_TEAM = ABCDE12345
   DF_BUNDLE_PREFIX = com.example.pressay
   ```

   The default `DF_BUNDLE_PREFIX` is registered to the Pressay team. With your own team, choose your own prefix. Your team must be able to provision the App Group `group.<prefix>.shared` for both targets and the Associated Domains capability used by the app.

3. **Keep Metro running.** The Debug app loads its JavaScript from Metro on the Mac at port `8081`.

4. **Run the app on the iPhone.** In Xcode, select the **PressayMobile** scheme and your iPhone, then choose **Product > Run**. On first install, trust your developer certificate in **Settings > General > VPN & Device Management**. When iOS asks to find devices on your local network, allow it.

5. **Sign in.** Request a code and read it from `[DF MAIL SINK]` as on the simulator. At build time, Xcode writes the Mac's IP address to `ip.txt` in the app bundle. The app and the keyboard use that host with port `10040` for the API. Rebuild after the Mac's address changes. Debug builds have no setting to change the API address, and Release builds use `https://api.pressay.ai`.

6. **Dictate into Notes.** Add the Pressay keyboard in **Settings > General > Keyboard > Keyboards** and allow Full Access. In a new note, switch to the Pressay keyboard, tap the microphone, say a sentence, and tap it again. The formatted text should appear in the note.

The public checkout at `6b39250` was verified on an iPhone 16 Pro Max with Xcode 27.2 against a self-hosted API. A Chinese test sentence played through the Mac speakers was transcribed by Soniox, formatted by Bailian `qwen3.8-flash`, and inserted into Notes by the keyboard. The build used the Pressay team. The device already had the Pressay keyboard and Full Access enabled, so adding the keyboard from scratch was not repeated.

## Troubleshooting

### The launcher cannot find Simulator.app

The `ios:mobile` script at the verified revision looks for the standalone `Simulator.app`. On Xcode 27, use **Product > Run** in the workspace to open Device Hub.

### CocoaPods rejects the Podfile checksum

Run plain `pod install` from `apps/mobile/ios`. On the verified checkout, `pod install --deployment` rejected a stale checksum. Plain `pod install` refreshed the checksum with the same dependency versions.

### Xcode cannot find Node or CMake

Xcode build phases can inherit a different `PATH` from the terminal. Use `command -v node cmake ninja` to identify your tool paths. If a build reports `node: command not found` or `spawnSync cmake ENOENT`, add the tool paths to the checkout-local Xcode configuration.

Create `artifacts/mobile/xcode-node`, replace the example directories with your tool paths, and make the file executable.

```sh
#!/bin/sh
export PATH="/path/to/node/bin:/path/to/native-tools/bin:$PATH"
exec /path/to/node/bin/node "$@"
```

```sh
chmod +x artifacts/mobile/xcode-node
```

Set `NODE_BINARY` in `apps/mobile/ios/Config/Local.xcconfig` to the absolute path of that wrapper. In `apps/mobile/ios/.xcode.env.local`, keep the `NODE_BINARY` generated by CocoaPods and add the same directories to `PATH`. Run the Xcode scheme again.

### The app cannot request a code

Check that the API listens on `127.0.0.1:10040` and that `/readyz` returns HTTP 200. If the app cannot load JavaScript, also check that Metro is running on port `8081` from the same checkout.

On a physical iPhone, check that the API runs with `HOST=0.0.0.0` and answers on the Mac's LAN address. Also check that the iPhone is on the same network and that Pressay has Local Network access in **Settings > Privacy & Security > Local Network**.

### The keyboard records, but no text appears

Check the API terminal or `artifacts/devlogs/server.ndjson`. A `voice.flow.asr_finalized` event with `final_chars` of `0` means no speech was recognized. Speak closer to the iPhone and retry. A `voice.flow.completed` event means the server returned text. In that case, confirm that the text field still has focus and that the Pressay keyboard is still active.

## Next steps

See [Platform support](../platform-support/) for the scope of each test. To check speech providers and text delivery on a Mac, follow [Quick start](../quick-start/).
