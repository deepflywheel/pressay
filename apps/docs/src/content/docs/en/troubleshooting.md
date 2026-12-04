---
title: Troubleshooting
description: Diagnose local API, mail, database, and provider problems in a Pressay development build.
---

## The API does not start

If port `10040` is in use, identify the listener and stop the old development server from the terminal that started it.

```sh
lsof -nP -iTCP:10040 -sTCP:LISTEN
```

For a desktop-only check, you can run the API on another port. Run the following commands in separate terminals. Keep port `10040` for the simulator guides.

```sh
PORT=10140 pnpm run dev:server
```

```sh
PRESSAY_API_BASE_URL=http://127.0.0.1:10140 pnpm run dev:desktop
```

If Docker reports that all predefined address pools are exhausted, assign the checkout’s Compose network a free subnet that does not overlap existing networks. Use `docker network ls` to list networks and `docker network inspect <network>` to check their subnets. The checkout uses `config/docker-compose.dev.yml`. Preserve the PostgreSQL data directory when adjusting its network. See the [clean-checkout record](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#clean-checkout-verification).

## The client cannot sign in

Verify the API address for your [client and device](../self-hosting/#connect-a-client). Check `/readyz` from the development machine. With the default development mail sink, request a new code and read it from the `[DF MAIL SINK]` entry in the API terminal.

## Readiness passes, but dictation fails

A development readiness response with `"writing": null` indicates that no text model is configured. Check the speech key and numbered text model settings in the repository root’s `.env.local`, then restart the API. Review the server error from a short test recording. For a different model ID, consult the [pricing requirements](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#text-model-providers).

## Platform-specific problems

- [macOS permissions and direct text insertion](../macos/#troubleshooting)
- [iOS Device Hub, CocoaPods, and Xcode build paths](../ios/#troubleshooting)

## Report a problem

Include the commit, OS and toolchain versions, platform and build type, reproduction steps, expected result, actual result, and relevant log excerpts. Remove keys, verification codes, personal information, and audio or transcript data. Use synthetic examples in public issues. See [Contributing](../contributing/) for reporting channels.
