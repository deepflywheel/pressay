---
title: Build and run Pressay on macOS
description: Build Pressay Dev, connect it to your API, and verify text insertion on macOS.
sidebar:
  label: macOS
---

Build Pressay Dev from source and verify dictation in a native macOS text field.

## Prerequisites

Install Xcode, Python 3, CMake, and Make. Follow [Quick start](../quick-start/) to install the workspace dependencies and start the local API with speech and text providers.

## Build and run

1. **Start the desktop development build** from the same checkout as the API. The command builds the shared dependencies and desktop app.

   ```sh
   pnpm run dev:desktop
   ```

2. **Sign in** with a test address and the code displayed next to `[DF MAIL SINK]` in the API terminal. The development client defaults to `http://127.0.0.1:10040`. To use a different API origin, set `PRESSAY_API_BASE_URL` for Pressay Dev when launching it.

3. **Grant system permissions.** Pressay Dev runs as a child of the terminal that started it, so macOS splits the permissions:
   - **Microphone** is granted to that terminal app, such as Terminal. When macOS asks, allow it for the terminal.
   - **Accessibility** is granted to Pressay Dev. Click **Request Accessibility Access** in Pressay Dev, choose **Open System Settings** in the macOS prompt, and turn on Pressay Dev under **Privacy & Security > Accessibility**.

   Quit Pressay Dev and run `pnpm run dev:desktop` again after you change a permission. If the official Pressay app is also running, quit it first, because both apps use the right Option key by default.

4. **Verify direct insertion.** Click inside a blank TextEdit document, start dictation with the configured shortcut (right Option by default), say a sentence, and tap the shortcut again. Keep focus in TextEdit until the text appears at the cursor.

## Troubleshooting

- **No audio captured.** Check the selected input and the microphone access of the terminal app that started Pressay Dev. Then try another short recording.
- **Pressay Dev is not listed under Accessibility.** The development build is ad hoc signed, so every new build counts as a new app for macOS. Request the permission again from Pressay Dev after each rebuild. If the app still does not appear, the checkout may be in a hidden or temporary folder such as `/private/tmp`. Copy `artifacts/desktop/runtime-shells/dev/Pressay Dev.app` to `~/Applications` and add that copy with the **+** button. The copy has the same signature, so the running app is granted too.
- **The shortcut opens the official app.** Quit the official Pressay app, or change the shortcut in one of the apps.
- **Transcription succeeded but the text is missing.** Check Accessibility access, then repeat the recording with the TextEdit cursor active until processing finishes. Switching focus while the request is in progress can prevent direct insertion.
- **Sign-in or processing fails.** Use the [shared troubleshooting guide](../troubleshooting/) to check the local API, email codes, and provider settings.

## Verified environment

The [clean-checkout test](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification) used public commits `755f6fa` and `6b39250` on Apple silicon. The built-in microphone, Soniox, and a Bailian text model produced text that appeared in TextEdit. The `6b39250` run started Pressay Dev from Terminal on macOS 27.2.1.
