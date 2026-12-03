---
title: Contributing to Pressay
description: Find the right package, run the relevant checks, and send a focused contribution.
sidebar:
  label: Contributing
---

## Find the right workspace

| Workspace                                      | Responsibility                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------- |
| `apps/desktop`                                 | Electron client and native helpers for macOS and Windows shortcuts and insertion. |
| `apps/mobile`                                  | React Native app, iOS keyboard extension, and Android IME.                        |
| `apps/server`                                  | API for sign-in, speech sessions, provider integrations, and billing.             |
| `apps/web`, `apps/admin`, `apps/docs`          | Public website, operator console, and developer documentation.                    |
| `packages/contracts`, `packages/local-storage` | Shared API contracts and client-side storage schemas.                             |

## Voice and data flow

The client captures audio and opens a speech session with the API. Depending on the configured route, the client can then send audio directly to the speech provider using scoped authorization from the server. Text processing uses the configured text provider. The client inserts the result and manages local history, while the server keeps account and service records in PostgreSQL.

See the [architecture guide](https://github.com/deepflywheel/pressay/blob/main/docs/architecture.md) for the audio, transcript, and storage flow. See [Data controls](https://pressay.ai/en/data-controls/) for the user-facing explanation.

## Make and verify a change

1. Use [Quick start](../quick-start/) or a platform guide to set up your checkout.
2. Keep the change focused. Use `pnpm run build:packages` after a fresh install or when shared packages change. Run `pnpm --filter <package> run test` for the affected package, and follow the [repository contribution guide](https://github.com/deepflywheel/pressay/blob/main/CONTRIBUTING.md) for formatting and native checks.
3. For developer docs, update the affected language versions under `apps/docs/src/content/docs/`. Run `pnpm --filter @pressay/docs run build`; use `pnpm --filter @pressay/docs run dev` to review the local site under `/docs/`.
4. In the pull request, explain the user impact and how you verified the change. Open an issue first for changes spanning multiple clients or the API.

## Report issues

Use [GitHub Issues](https://github.com/deepflywheel/pressay/issues) for public bugs and proposed changes. Follow the [security policy](https://github.com/deepflywheel/pressay/blob/main/SECURITY.md) for private vulnerability reports.
