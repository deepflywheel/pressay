<p align="center">
  <img src="packages/assets/brand/icon/app-icon.svg" width="80" height="80" alt="">
</p>
<h1 align="center">Pressay</h1>
<p align="center">
  <strong>Privacy-first, open-source AI voice input</strong>
</p>
<p align="center">
  Speak naturally and get clear, ready-to-use text right where you're typing.
</p>
<p align="center">
  <img src="apps/web/public/community/pressay-wechat-qr.png" width="160" height="160" alt="QR code for the Pressay WeChat community"><br>
  Scan with WeChat to join the <a href="https://pressay.ai/en/contact/#contact-community">Pressay discussion group</a>.
</p>
<p align="center">
  <a href="https://pressay.ai/en/">Website</a> ·
  <a href="#download">Download</a> ·
  <a href="#privacy-and-self-hosting">Privacy &amp; self-hosting</a> ·
  <a href="#build-and-run-locally">Build from source</a> ·
  <a href="https://pressay.ai/docs/">Developer docs</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="#faq">FAQ</a>
</p>
<p align="center">
  <a href="LICENSE"><img src="docs/assets/badges/license.svg" alt="MIT license"></a>
  <a href="https://pressay.ai/en/download/"><img src="docs/assets/badges/macos.svg" alt="macOS 13 or later"></a>
  <a href="https://pressay.ai/en/download/"><img src="docs/assets/badges/windows.svg" alt="Windows 10 or later"></a>
  <a href="https://apps.apple.com/app/id6793432219"><img src="docs/assets/badges/ios.svg" alt="iOS 16.1 or later"></a>
  <a href="https://play.google.com/store/apps/details?id=com.deepflywheel.pressay"><img src="docs/assets/badges/android.svg" alt="Android 7.0 or later"></a>
</p>

Pressay is an open-source alternative to **Typeless**, **Wispr Flow**, and **Tencent's Chatterfly**. It's for everyday writing across apps, from messages and emails to documents and prompts for AI tools.

## Voice input in your apps

- **Dictate.** Use a desktop shortcut or the Pressay mobile keyboard. Pressay refines your speech as you talk and inserts the result where you're typing, with the goal of preserving your meaning and tone.
- **Write or revise by voice.** Say what you want to write, or use a spoken instruction to revise selected text.
- **Translate as you speak.** Choose a target language and insert the translation directly into your conversation or document.

## Download

| Platform          | Install                                                                               |
| ----------------- | ------------------------------------------------------------------------------------- |
| macOS and Windows | [Pressay downloads](https://pressay.ai/en/download/)                                  |
| iOS               | [App Store](https://apps.apple.com/app/id6793432219)                                  |
| Android           | [Google Play](https://play.google.com/store/apps/details?id=com.deepflywheel.pressay) |

## Privacy and self-hosting

Dictation history stays on your device, with controls for how long to keep it. Voice input uses cloud processing. Depending on the feature and configuration, speech and text providers may receive audio, transcripts, or relevant writing context. The [data controls guide](https://pressay.ai/en/data-controls/) explains which data each feature sends, where it goes, and what can be retained.

This repository includes the four platform clients, the server used for the hosted service, the website, and the admin app. You can inspect the code that handles your input, use the official hosted service, or run the server with your own database and provider credentials. See the [self-hosting setup](#self-hosting) for configuration and build details.

## Build and run locally

Use [Node.js](.nvmrc) 26.14.0 or later, pnpm 11.29.0, and a running Docker engine
with Compose. Install Python 3, CMake, and Make for the shared word-count
build. Clone the public repository and install the pinned dependencies.

```sh
git clone https://github.com/deepflywheel/pressay.git
cd pressay
pnpm install --frozen-lockfile
```

To prepare native test machines too, use `pnpm deps:install` in place of the install command above.

From the repository root, start the local PostgreSQL container and development API.

```sh
pnpm run dev:server
```

In another terminal, check both endpoints. Each should return HTTP 200.

```sh
curl --fail http://127.0.0.1:10040/livez
curl --fail http://127.0.0.1:10040/readyz
```

To run the server, desktop app, website, and admin app together instead, use [`pnpm dev`](docs/deployment.md#local-development-console) or `pnpm dev:stream` for plain logs. Run `pnpm dev:stop` from the same checkout to stop that session.

Keep the server running while trying a client. Press Ctrl+C to stop the API.
Run `pnpm run db:stop` to stop the database container and keep its data.

| Component | Local development                                                                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop   | `pnpm run dev:desktop` on macOS or Windows. The build needs CMake and the native toolchain. Use Xcode on macOS and Visual Studio C++ build tools with the .NET 8 SDK or later on Windows. |
| Website   | `pnpm run dev:web`                                                                                                                                                                        |
| Admin     | `pnpm run dev:admin`                                                                                                                                                                      |
| Mobile    | Follow the [iOS and Android setup](apps/mobile/README.md).                                                                                                                                |

### Try dictation on macOS

1. For live dictation, set `PRESSAY_SPEECH_SONIOX_API_KEY` and one [numbered text model](docs/deployment.md#text-model-providers) in an untracked `.env.local` at the repository root. Use the [development template](env/server/dev.env.example) as a starting point and restart `pnpm run dev:server` after changing the file.
2. Run `pnpm run dev:desktop` from the same checkout. In Pressay Dev, enter a test email and use the verification code from the `[DF MAIL SINK]` entry in the API terminal.
3. Enable Microphone and Accessibility access for Pressay Dev when prompted. Open a blank TextEdit document, focus it, and tap the configured dictation shortcut to start recording. Say a sentence, then tap the shortcut again. The default for macOS Pressay Dev is the right Option key. The formatted text should appear at the cursor.

For a simulator login, follow the [iOS setup for Xcode 27 and Device Hub](apps/mobile/README.md#ios-simulator-on-xcode-27). Both clients use the same development API on port `10040`.

Run `pnpm run build` for the workspace JavaScript build and desktop artifacts.
Native mobile builds use their own platform commands. See
[Contributing](CONTRIBUTING.md) for the checks to run before opening a pull request
and [Architecture](docs/architecture.md) for the code and data flow.

## Format source

Run `pnpm format web` after editing JavaScript, TypeScript, Astro, CSS, HTML, or workspace configuration. Use `pnpm format:check web` to check without writing. The product verification command runs this check as well.

For native changes, use `pnpm format swift`, `pnpm format kotlin`, `pnpm format clang`, or `pnpm format csharp`. Both commands accept `native` for all four groups and default to `all` when no group is given. Run the applicable native format checks locally before opening a pull request.

| Group    | Local prerequisites                                                                                                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `swift`  | [SwiftFormat 0.64.7](https://github.com/nicklockwood/SwiftFormat/releases/tag/0.64.7) on `PATH`                                                                                                                                |
| `kotlin` | JDK 17 and [ktlint 1.8.0 CLI JAR](https://repo.maven.apache.org/maven2/com/pinterest/ktlint/ktlint-cli/1.8.0/ktlint-cli-1.8.0-all.jar). Set `DF_PRESSAY_KTLINT_JAR` to the JAR path and use `JAVA_HOME` or put Java on `PATH`. |
| `clang`  | [clang-format 21.1.8](https://pypi.org/project/clang-format/21.1.8/) on `PATH`, for C, C++, and Objective-C                                                                                                                    |
| `csharp` | [.NET SDK 8.0.129](https://dotnet.microsoft.com/en-us/download/dotnet/8.0) selected by `dotnet --version`                                                                                                                      |

Formatters skip generated sources, dependency lockfiles, runtime prompt Markdown, recorded JSON fixtures, vendored files, and published source snapshots. Change generated files through their generators.

## Self-hosting

Use the [local development setup](#build-and-run-locally) to evaluate self-hosting with local email codes. For a production deployment, provision PostgreSQL and load the settings in the [production environment template](env/server/prod.env.example) into the server process. Configure a session signing key, Soniox, a text model, and a mail provider. From the repository root, build the server, apply migrations, and start the API.

```sh
pnpm --filter '@pressay/server...' run build
pnpm --filter @pressay/server run migrate apply
pnpm --filter @pressay/server start
```

See the [deployment guide](docs/deployment.md#production-configuration) for database connection requirements, provider configuration, and optional integrations. See the [clean-checkout verification record](docs/deployment.md#clean-checkout-verification) for the environments tested and the issues encountered.

## FAQ

### Where is my local sign-in code?

With the default development configuration, the API prints the code in the server terminal under `[DF MAIL SINK]`. Use the code from that terminal to sign in on either client.

### Why does the API report ready before dictation works?

Development readiness is enough for local sign-in. A `writing` value of `null` in `/readyz` indicates that a text model is missing. Configure Soniox and a text model for live dictation, then restart the API. A recording through the client verifies the provider requests end to end.

### What if port 10040 is already in use?

Use `lsof -nP -iTCP:10040 -sTCP:LISTEN` to identify the listener. If you own that process and can stop it, reuse `10040` for both desktop and simulator validation. For a desktop-only check, `PORT=10140 pnpm run dev:server` and `PRESSAY_API_BASE_URL=http://127.0.0.1:10140 pnpm run dev:desktop` point both processes at an alternate port. Use `10040` for the iOS setup documented here.

### What if Docker reports that all predefined address pools are exhausted?

Check existing Compose networks with `docker network ls`. Free an unused network you own or have the Docker host administrator assign a free subnet to the checkout's Compose network. Then retry `pnpm run dev:server`.

### How do I run the iOS simulator on Xcode 27?

Open the workspace in Xcode, select an iPhone simulator, and run the `PressayMobile` scheme. Xcode 27 displays the simulator in Device Hub. The [iOS guide](apps/mobile/README.md#ios-simulator-on-xcode-27) covers the native dependencies, build environment, and local sign-in check.

### Which clients connect to a self-hosted API?

Use the development clients in this checkout for the local API. The distributed desktop and store builds are configured for `https://api.pressay.ai`.

## License

Pressay is licensed under the [MIT License](LICENSE). See the
[third-party notices](THIRD_PARTY_NOTICES.md) for included components and assets.
Report vulnerabilities through the [security policy](SECURITY.md).
