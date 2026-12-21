---
title: Self-hosting Pressay
description: Evaluate Pressay locally, configure your own API and providers, and check client compatibility.
sidebar:
  label: Self-hosting
---

Run the Pressay API with your own PostgreSQL database and provider credentials. The [platform support table](../platform-support/) shows which client workflows have been verified.

## Local evaluation

Start with [Quick start](../quick-start/) or the [iOS build guide](../ios/). `pnpm run dev:server` starts PostgreSQL and the development API on port `10040`. The default development mail sink prints sign-in codes in the API terminal. Stop the API with Ctrl+C and run `pnpm run db:stop` to stop the database container while retaining its data.

## Text model providers

Set `PRESSAY_ASR_1_API_KEY` for speech recognition. For text processing, configure `PRESSAY_LLM_1_PROVIDER` and `PRESSAY_LLM_1_MODEL`, plus the settings for your chosen provider.

| Provider            | Settings                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `openai-compatible` | Set `PRESSAY_LLM_1_BASE_URL` to the Chat Completions API base and provide `PRESSAY_LLM_1_API_KEY` if required.   |
| `bailian`           | Set `PRESSAY_LLM_1_BASE_URL` and `PRESSAY_LLM_1_API_KEY` for the workspace accepted by the adapter.              |
| `bedrock`           | Set `PRESSAY_LLM_1_REGION` to a supported US region and supply credentials through the AWS SDK credential chain. |

Use the [provider configuration reference](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#text-model-providers) for workspace restrictions, additional models, and pricing requirements. Restart the API after changing settings.

Review each configured provider’s data retention rules. Ordinary dictation may send text and context to multiple providers at the same time. For [automatic dictionary additions](https://pressay.ai/en/data-controls/#dictionary-learning), a provider can receive the inserted text, the available app name and snapshots from before and after a correction. These snapshots can include the entire text of a short field. Another configured provider may receive the same content only if the first does not return a usable result.

## Configure a server

:::note[Verification scope]
The public checkout was tested with the development API. The production configuration below follows the repository’s deployment reference. End-to-end production deployment and recovery are pending verification.
:::

1. **Prepare PostgreSQL and runtime settings.** Start from the [production environment template](https://github.com/deepflywheel/pressay/blob/main/env/server/prod.env.example). Set `NODE_ENV=production`, `DATABASE_URL`, `PRESSAY_AUTH_SESSION_SIGNING_KEY` (at least 32 characters), and the speech and text providers. A remote PostgreSQL connection requires `sslmode=verify-full` and `sslrootcert`.
2. **Configure email.** Set `PRESSAY_MAIL_PROVIDER`, `PRESSAY_MAIL_FROM`, and the provider credentials. See the [deployment reference](https://github.com/deepflywheel/pressay/blob/main/docs/deployment.md#production-configuration) for supported providers and the remaining settings. The mail provider receives the recipient’s address and message content when you send sign-in or account deletion verification codes or necessary privacy policy notices.
3. **Build, migrate, and start.** Load the production settings into the process environment and run these commands at the repository root.

   ```sh
   pnpm --filter '@pressay/server...' run build
   pnpm --filter @pressay/server run migrate apply
   pnpm --filter @pressay/server start
   ```

## Connect a client

| Client                                     | API origin                                                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Pressay Dev desktop                        | Defaults to `http://127.0.0.1:10040`. Set `PRESSAY_API_BASE_URL` for a different origin in the development build. |
| iOS Debug simulator                        | Uses `http://127.0.0.1:10040` for the documented local workflow.                                                  |
| iOS Debug on a physical iPhone             | Uses the Mac's LAN address with port `10040`, recorded at build time. The API must run with `HOST=0.0.0.0`.       |
| Android development emulator               | Uses `http://10.0.2.2:10040` to reach the host API.                                                               |
| Official desktop installers and store apps | Use `https://api.pressay.ai`.                                                                                     |

## Operate and upgrade

For a public-facing API, plan HTTPS termination and confirm that your reverse proxy passes WebSocket connections. Verify `/livez`, `/readyz`, email delivery, and an actual recording through the client you intend to use. After a restart, repeat the end-to-end check.

Before upgrading, record the deployed revision and check the release notes and migrations. Back up PostgreSQL and rehearse restoration into a separate database. Test upgrades and migration compatibility in staging. Plan to restore the matching database backup and application revision if a rollback requires undoing a schema change.
