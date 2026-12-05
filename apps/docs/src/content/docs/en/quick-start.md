---
title: Quick start
description: Start a local Pressay API and dictate your first sentence into TextEdit on macOS.
---

Build Pressay from the public repository and dictate a sentence into TextEdit. You’ll use a local API and PostgreSQL, with Soniox for speech recognition and a text model for formatting.

## Before you start

Install Git, Node.js 26.14.0 or later, pnpm 11.29.0, and Docker with Compose. On macOS, install Xcode and make Python 3, CMake, and Make available in your terminal. Have a Soniox API key and credentials for a [supported text model](../self-hosting/#text-model-providers).

## Dictate your first sentence

1. **Install the pinned dependencies.** Run the remaining commands from the repository root.

   ```sh
   git clone https://github.com/deepflywheel/pressay.git
   cd pressay
   pnpm install --frozen-lockfile
   ```

2. **Configure the providers.** Use [the development environment template](https://github.com/deepflywheel/pressay/blob/main/env/server/dev.env.example) as a starting point. Put your Soniox key in `PRESSAY_SPEECH_SONIOX_API_KEY` and configure one numbered text model in the untracked `.env.local` at the repository root. Keep your credentials outside version control.

3. **Start the API and PostgreSQL.** Keep the API running in this terminal.

   ```sh
   pnpm run dev:server
   ```

   From another terminal, check that both endpoints return HTTP 200.

   ```sh
   curl --fail http://127.0.0.1:10040/livez
   curl --fail http://127.0.0.1:10040/readyz
   ```

   :::note[Verify the recording too]
   Development readiness checks the server. A response with `"writing": null` means the text model is missing. The recording in step 5 verifies the providers and text delivery together.
   :::

4. **Run Pressay Dev and sign in.** Use a test address such as `pressay-local@example.com` and enter the code printed next to `[DF MAIL SINK]` in the API terminal.

   ```sh
   pnpm run dev:desktop
   ```

5. **Dictate into TextEdit.** Grant Microphone access to your terminal app and Accessibility access to Pressay Dev, as described in the [macOS guide](../macos/#build-and-run), then restart Pressay Dev. Open a blank TextEdit document, place the cursor in it, and tap the configured dictation shortcut. The default in macOS Pressay Dev is the right Option key. Say “The green notebook is on the kitchen table,” then tap the shortcut again. Keep TextEdit focused until the formatted text appears at the cursor.

## Next steps

- See the [macOS guide](../macos/) for device permissions and insertion troubleshooting.
- Follow the [iOS guide](../ios/) to sign in on an iPhone simulator or dictate on a physical iPhone.
- See [Self-hosting](../self-hosting/) for configuration, client connections, and server operation.
