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
  <a href="https://pressay.ai/en/">Website</a> ·
  <a href="#download">Download</a> ·
  <a href="#privacy-and-self-hosting">Privacy &amp; self-hosting</a> ·
  <a href="#build-and-run-locally">Build from source</a> ·
  <a href="docs/architecture.md">Architecture</a>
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

Use [Node.js](.nvmrc) 24.15 or later, pnpm 11.7.0, and a running Docker engine
with Compose. Install Python 3, CMake, and Make for the shared word-count
build. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run dev:server
```

The command starts the checkout's local PostgreSQL container and the API.
In another terminal, check that the server is live and ready.

```sh
curl --fail http://127.0.0.1:10040/livez
curl --fail http://127.0.0.1:10040/readyz
```

Keep the server running while trying a client. Press Ctrl+C to stop the API.
Run `pnpm run db:stop` to stop the database container and keep its data.

| Component | Local development                                                                                                                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop   | `pnpm run dev:desktop` on macOS or Windows. The build needs CMake and the native toolchain. Use Xcode on macOS and Visual Studio C++ build tools with the .NET 8 SDK on Windows. |
| Website   | `pnpm run dev:web`                                                                                                                                                               |
| Admin     | `pnpm run dev:admin`                                                                                                                                                             |
| Mobile    | Follow the [iOS and Android setup](apps/mobile/README.md).                                                                                                                       |

Development supports local sign-in. Configure your own speech and text
providers for live voice requests, and your own accounts for OAuth and
payments. See the [development environment template](env/server/dev.env.example)
for configuration keys. Export the values you need before starting the server.
For a local env file, include only the settings you use and launch it with
`node --env-file=.env.local scripts/runtime/run-local.mjs --script dev:server`.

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

The [server environment template](env/server/dev.env.example) lists the local settings and integration entry points. Load the settings into the server process and use your own provider, OAuth and Stripe credentials. See [deployment](docs/deployment.md) for the server build and migration commands.

The existing store and desktop releases are built for the official service. Development clients have local backend options. Full production signing, store submissions, and third-party provider paths require separate validation.

## License

Pressay is licensed under the [MIT License](LICENSE). See the
[third-party notices](THIRD_PARTY_NOTICES.md) for included components and assets.
Report vulnerabilities through the [security policy](SECURITY.md).
