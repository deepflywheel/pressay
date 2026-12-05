---
title: Build and run Pressay on Windows
description: Prepare the Windows toolchain, build Pressay Dev, and connect it to a development API.
sidebar:
  label: Windows
---

:::note[Verification scope]
Verified on December 3, 2026 from public commit `6b39250` on Windows 11 with Visual Studio 2026 C++ tools and the .NET 10 and 11 SDKs: Pressay Dev and the Windows helper built, local sign-in succeeded, and dictation was inserted directly into a native text field.
:::

## Prerequisites

Install Git, Node.js 26.14.0 or later, pnpm 11.29.0, Python 3, and the .NET 8 SDK or later. The Windows helper targets .NET 8 and is published self-contained. Install Visual Studio C++ Build Tools with the x64 and ARM64 compilers and CMake components required by the native recording library. If the API will also run on Windows, set up Docker with Compose for PostgreSQL.

## Development setup

1. **Clone and install dependencies.** In PowerShell, use the `pnpm.cmd` launcher. This also works when the shell blocks the `pnpm.ps1` script.

   ```powershell
   git clone https://github.com/deepflywheel/pressay.git
   Set-Location pressay
   pnpm.cmd install --frozen-lockfile
   ```

2. **Start the development API.** Use [Self-hosting](../self-hosting/) to configure the providers and start the API. When the API runs on the same machine, Pressay Dev defaults to `http://127.0.0.1:10040`. For another origin reachable from Windows, set `$env:PRESSAY_API_BASE_URL` before launching Pressay Dev.

3. **Run Pressay Dev** from the repository root.

   ```powershell
   pnpm.cmd run dev:desktop
   ```

4. **Check sign-in and dictation.** Use a test address and the code in the API terminal. With Windows microphone access enabled, dictate into a focused text field such as Notepad. Use the shortcut displayed in Pressay and keep the editor focused until the text appears.

## Troubleshooting

- **Pressay Dev exits right after launch.** Only one Pressay Dev runs at a time. If Pressay Dev from another checkout is already running, the new launch exits and brings the existing window forward, and that window may be connected to a different API. Quit the other instance first.
- **The API stops after Pressay Dev starts.** `dev:desktop` rebuilds shared workspace packages. If `dev:server` is already running, its file watcher can restart the API while a package's `dist` output is missing, and the API then waits at "Waiting for file changes". Restart `dev:server` after Pressay Dev has started.
