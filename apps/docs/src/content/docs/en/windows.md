---
title: Build and run Pressay on Windows
description: Prepare the Windows toolchain, build Pressay Dev, and connect it to a development API.
sidebar:
  label: Windows
---

:::note[Verification scope]
This guide describes the repository’s Windows development setup. Build and dictation are pending verification.
:::

## Prerequisites

Install Git, Node.js 24.15 or later, pnpm 11.7.0, Python 3, and the .NET 8 SDK. Install Visual Studio C++ Build Tools with the x64 and ARM64 compilers and CMake components required by the native recording library. If the API will also run on Windows, set up Docker with Compose for PostgreSQL.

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
