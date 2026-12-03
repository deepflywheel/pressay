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

3. **Grant system permissions.** In System Settings, open **Privacy & Security** and grant Pressay Dev access under **Microphone** and **Accessibility**. Follow any macOS prompt to relaunch the app.

4. **Verify direct insertion.** Click inside a blank TextEdit document, start dictation with the configured shortcut (right Option by default), say a sentence, and tap the shortcut again. Keep focus in TextEdit until the text appears at the cursor.

## Troubleshooting

- **No audio captured.** Check the selected input and microphone access for Pressay Dev. Then try another short recording.
- **Transcription succeeded but the text is missing.** Check Accessibility access, then repeat the recording with the TextEdit cursor active until processing finishes. Switching focus while the request is in progress can prevent direct insertion.
- **Sign-in or processing fails.** Use the [shared troubleshooting guide](../troubleshooting/) to check the local API, email codes, and provider settings.

## Verified environment

The [clean-checkout test](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification) used public commit `755f6fa` on Apple silicon. The built-in microphone, Soniox, and a Bailian text model produced text that appeared in TextEdit.
