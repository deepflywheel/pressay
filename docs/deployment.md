# Deploy the server

Build from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm --filter '@pressay/server...' run build
```

Use your own PostgreSQL database and load the [production configuration](#production-configuration) into the server process. Run `pnpm --filter @pressay/server run migrate apply` to apply database migrations, then run `pnpm --filter @pressay/server start`. Keep provider keys server-side.

## Development configuration

`pnpm run dev:server` sets `NODE_ENV=development` and starts local PostgreSQL. The [development template](../env/server/dev.env.example) can be loaded as-is for local sign-in and client connectivity. Development uses a local email sink until a delivery provider is configured. Look for `[DF MAIL SINK]` in the server terminal for the verification code. A loopback-only development server running on macOS also posts the code as a system notification. Set `DATABASE_URL` only if you want to connect to a different database.

For each realtime ASR provider, configure consecutive slots starting at 1 with the same three fields: `PRESSAY_ASR_1_PROVIDER`, `PRESSAY_ASR_1_MODEL`, and `PRESSAY_ASR_1_API_KEY`. Slot order sets the default priority. Supported adapters are `soniox` and `bailian`. The Bailian key must be restricted to the configured streaming recognition model.

For live dictation, supply `PRESSAY_ASR_1_API_KEY` for realtime speech. The development server warns at startup when speech credentials or text model settings are missing. Pressay Dev reports missing speech credentials when you try dictation. For text processing, add a [numbered model block](#text-model-providers). Add the settings you use to an untracked `.env.local` at the repository root. `pnpm run dev`, `pnpm run dev:stream`, and `pnpm run dev:server` load the file at launch. Restart the command after changing the file.

For Bedrock, you can use an existing AWS SDK credential source or set `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` together in `.env.local`. Use temporary credentials from your own AWS account with permission to invoke the selected model in the configured region. Replace the three values when the session expires.

### Local development console

Run `pnpm run dev` in an interactive terminal. Desktop opens first. Use arrow keys or Tab to switch views. Keys `1`–`4` select Desktop, Server, Web and Admin. Use `5` for all output, `6` for likely errors and `7` for build and infrastructure tasks. An asterisk indicates that a service has emitted output. Error counts are based on matching log lines and do not indicate service health.

Use `/` to filter the current view, Enter to keep the filter, Esc to clear it, Page Up and Page Down to review output, and End to resume live output. Narrow terminals keep the selected view and restore the sidebar when enlarged. Press Ctrl+C to stop the session or run `pnpm dev:stop` in another terminal in the same checkout. The console leaves mouse selection to your terminal.

Desktop and All show the known macOS SetApplicationIsDaemon parameter error (−50) as a yellow warning with the original message. This exact diagnostic is excluded from Errors and its count.

Each view retains up to 1,500 lines. Lines longer than 4,096 characters are shortened for display. Use `pnpm run dev:stream` for full plain logs or redirect output to a file.

## Clean-checkout verification

Verified on December 3, 2026 from public commit `755f6fa` on Apple silicon with Node.js 24.15.0, pnpm 11.7.0, Xcode 27.2, and CocoaPods 1.17.0.

| Check                 | Observed result                                                                                                                                                                                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install and local API | `pnpm install --frozen-lockfile` succeeded. PostgreSQL started, and `/livez` and `/readyz` both returned HTTP 200. Both clients were verified against `http://127.0.0.1:10040`.                                                                                                              |
| macOS Pressay Dev     | The built-in microphone captured a test sentence played through the speakers. Soniox transcribed it, and Bailian `qwen3.8-flash` formatted it. Pressay reported direct insertion, and TextEdit contained “The green notebook is on the kitchen table.”                                       |
| iOS Simulator         | The Debug host app and keyboard extension built and installed on an iPhone 17 Pro running iOS 26.5. The app launched in Device Hub. Email challenge creation, session creation, and `GET /api/v1/me` returned HTTP 200 from the local API, and the app advanced to the privacy introduction. |

Issues encountered during verification:

- Port `10040` was occupied initially. The first API check used `10140`. After the previous development process stopped, both client checks used `10040`.
- Docker had exhausted its automatic address pools. A dedicated Compose network with a free subnet let the checkout's PostgreSQL instance start.
- The first desktop recording was transcribed, but focus had moved away from TextEdit when the output was ready. A second run with TextEdit focused through delivery confirmed direct insertion.
- The iOS development launcher looked for `Simulator.app` on Xcode 27. Running the workspace from Xcode opened Device Hub. CocoaPods deployment mode rejected the Podfile checksum, and plain `pod install` refreshed that checksum with the same dependency versions.
- Xcode's script environment could not find Node and CMake. The [checkout-local Xcode configuration](../apps/mobile/README.md#xcode-build-scripts-cannot-find-node-or-cmake) supplied both paths. One retry also stalled in Xcode's SDK stat cache, and the build proceeded after restarting Xcode and regenerating that cache.

### Device re-verification

Verified on December 3, 2026 from public commit `6b39250` on Apple silicon with macOS 27.2.1, Node.js 26.13.1, pnpm 11.7.0, Xcode 27.2, and CocoaPods 1.17.0. The API ran from the same clean checkout with `.env.local` supplying a Soniox key, one Bailian text model (`qwen3.8-flash`), and `HOST=0.0.0.0`.

| Check                       | Observed result                                                                                                                                                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install and local API       | `pnpm install --frozen-lockfile` and `pnpm run dev:server` succeeded. Without `.env.local`, the API started but reported that live dictation was unavailable. With the providers configured, `/readyz` returned HTTP 200 on the Mac's LAN address.                                                |
| macOS Pressay Dev           | Started from Terminal. Email sign-in succeeded. After Accessibility and Microphone access were granted, dictation inserted “The green notebook is on the kitchen table.” into TextEdit, and the onboarding exercise turned a self-corrected Chinese sentence into its final intent.               |
| iOS on an iPhone 16 Pro Max | The Debug app and keyboard extension built with the Pressay team and installed on the device. The app reached the API at the Mac's LAN address, signed in with an email code, and the Pressay keyboard inserted a dictated Chinese sentence into Notes. The server logged `voice.flow.completed`. |

Issues encountered during re-verification:

- The API binds to `127.0.0.1` by default. A physical iPhone needs `HOST=0.0.0.0`.
- Pressay Dev inherits macOS privacy attribution from the process that starts it. Microphone access was granted to Terminal, and Accessibility access to Pressay Dev. When Pressay Dev was started by another app's shell, its permission requests were attributed to that app.
- The ad hoc signed development app did not appear in the Accessibility list when added from a checkout under `/private/tmp`. A copy in `~/Applications` with the same code signature could be added, and the grant applied to the running app.
- The official Pressay app also listens for the right Option key. It was quit during the desktop test.
- The repository does not set `DF_DEVELOPMENT_TEAM`, so a device build needs a team in `apps/mobile/ios/Config/Local.xcconfig` or on the command line. Other teams also need their own `DF_BUNDLE_PREFIX`, App Group, and Associated Domains capability, which this run did not test.
- Debug device builds derive the API address from the Metro host, so Metro must keep running on the same network. Release builds always use `https://api.pressay.ai`.
- After sign-in, `POST /api/v1/billing/store-orders/context` returned HTTP 503 because store billing was not configured. Dictation was unaffected.
- One iPhone recording was finalized with no recognized text because the playback was too quiet. A louder retry succeeded.

### Windows and Android re-verification

Verified on December 3, 2026 from public commit `6b39250` with one development API on Windows 11. That API used Soniox and Bailian `qwen3.8-flash` and listened on `127.0.0.1:10140`.

| Check                   | Observed result                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows Pressay Dev     | Node.js 24.22.1, pnpm 11.7.0, Visual Studio 2026 C++ tools, and the .NET 10 and 11 SDKs built Pressay Dev and the Windows helper. A test sentence played through the speakers was inserted directly into a native Windows text field as “The green notebook is on the kitchen table.” |
| Android physical device | A OnePlus PJF110 running Android 16 installed a Debug APK built in WSL with JDK 21. Email sign-in succeeded through `adb reverse`, and the Pressay Dev keyboard inserted “The green notebook is on the kitchen table.” into the system Settings search field.                         |

Issues encountered during this re-verification:

- `pnpm run dev:desktop` rebuilt shared workspace packages while `pnpm run dev:server` was running. The API's file watcher restarted while a package's `dist` output was missing, and the API stopped at "Waiting for file changes" until it was restarted.
- Pressay Dev from another checkout was already running. The single-instance lock made the new launch exit until that instance was closed.
- The Android device was attached to Windows while the build ran in WSL. The APK was installed with the Windows `adb`, which also set the port mappings. Metro reported a missing `dist` output for `@pressay/contracts` until the workspace dependencies were built and Metro restarted with `--reset-cache`.

Production deployment, adding the iOS keyboard on a device from scratch, and the Android emulator remain outside these verification records.

## Production configuration

Start with the [production template](../env/server/prod.env.example). Use the `PRESSAY_` names for application settings and omit unused assignments entirely. Some settings reject an empty string. The server accepts previous names for existing deployments and rejects conflicting values when both names for a setting are supplied.

- Set `NODE_ENV=production`, `DATABASE_URL`, `PRESSAY_AUTH_SESSION_SIGNING_KEY` (at least 32 characters), and `PRESSAY_ASR_1_API_KEY`. For a remote PostgreSQL database, the connection string must specify `sslmode=verify-full` and `sslrootcert`.
- Configure at least one [numbered text model](#text-model-providers).
- Set `PRESSAY_MAIL_PROVIDER` and `PRESSAY_MAIL_FROM`. Use a sender such as `Example <message@notify.example.org>`. For `resend`, supply `PRESSAY_MAIL_RESEND_API_KEY`. For `directmail`, supply `PRESSAY_MAIL_DIRECTMAIL_SMTP_HOST`, `PRESSAY_MAIL_DIRECTMAIL_SMTP_USER`, and `PRESSAY_MAIL_DIRECTMAIL_SMTP_PASSWORD`. Production DirectMail accepts `smtpdm.aliyun.com` or `smtpdm-ap-southeast-1.aliyun.com` and requires the SMTP user to match the sender mailbox.

### Text model providers

Use `PRESSAY_LLM_1_PROVIDER` and `PRESSAY_LLM_1_MODEL` for one model. For each additional branch, use its own positive integer in the same field names. The first branch is the one with the lowest number. Gaps are allowed and line order is irrelevant.

| Provider value      | Other fields in the same numbered block                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `bedrock`           | `REGION` uses a supported US AWS region. Provide AWS credentials through the standard credential chain.           |
| `bailian`           | `BASE_URL` and `API_KEY` must match the allowed workspace for this mode.                                          |
| `openai-compatible` | `BASE_URL` points to the Chat Completions API base. Set `API_KEY` if the endpoint requires Bearer authentication. |

Full-context dictation and voice commands launch the configured branches simultaneously. During the priority wait, a qualified result can win as soon as every higher-priority branch has failed. When the wait expires, the highest-priority qualified result wins. If no result is available at that point, the first qualified result before the existing hard deadline wins. The server cancels pending requests after selection. Dictionary learning uses the first numbered model. If a numbered block is present but incomplete, the server reports the missing fields at startup.

With no numbered fields, the server still accepts the existing unnumbered model and race settings. For Bedrock branches, `PRESSAY_LLM_REGION` can provide a shared region when the numbered `REGION` field is absent. Existing model pricing checks still apply to `/readyz`. Self-hosted deployments using new model IDs need matching entries in `model_prices` for priced readiness.

#### Bailian Base URL restriction

The `bailian` adapter accepts one configured workspace per runtime mode. Its Base URL is `https://<workspace-id>.us-east-1.maas.aliyuncs.com/compatible-mode/v1`, with the workspace selected in the [runtime source](../apps/server/src/integrations/llm/refine-provider.ts). To connect a separate workspace through its Chat Completions API, use `openai-compatible` with that workspace's URL and key.

## Optional configuration

Add settings here only when overriding a default or enabling the corresponding feature.

### Server and deployment defaults

| Setting                                | When to configure                                                                                                                                              |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST`, `PORT`                         | Override the default bind address `127.0.0.1` or port `10040`, for example inside a container.                                                                 |
| `PRESSAY_CORS_ALLOWED_ORIGINS`         | Supply a comma-separated allowlist for browser deployments that use different origins. The defaults are `http://127.0.0.1:10041` and `http://127.0.0.1:10042`. |
| `PRESSAY_REALM`                        | Defaults to `global`. Set `cn` for a China-realm deployment.                                                                                                   |
| `PRESSAY_AUTH_ADMIN_EMAIL_ALLOWLIST`   | Supply a comma-separated list of administrator emails. An empty allowlist denies Admin access.                                                                 |
| `PRESSAY_FREE_WEEKLY_WORD_LIMIT`       | Override the default weekly Free limit of 50,000 words. The value must be a positive integer.                                                                  |
| `PRESSAY_CLOUDFRONT_ORIGIN_VERIFY_KEY` | Set only for a deployment that sends a matching `X-DF-Origin-Verify` header from CloudFront to the API.                                                        |

### Browser sign-in

Omit both OAuth groups to use email sign-in alone. For an enabled integration, register its callback with the provider and supply every setting in that group.

- Google uses `PRESSAY_AUTH_GOOGLE_CLIENT_ID`, `PRESSAY_AUTH_GOOGLE_CLIENT_SECRET`, and `PRESSAY_AUTH_GOOGLE_REDIRECT_URI`. The callback path is `/api/v1/auth/oauth/google/callback`. Production requires the origin `https://api.pressay.ai`; development uses HTTP on `127.0.0.1`.
- Apple uses `PRESSAY_AUTH_APPLE_CLIENT_ID`, `PRESSAY_AUTH_APPLE_TEAM_ID`, `PRESSAY_AUTH_APPLE_KEY_ID`, `PRESSAY_AUTH_APPLE_PRIVATE_KEY`, and `PRESSAY_AUTH_APPLE_REDIRECT_URI`. The callback path is `/api/v1/auth/oauth/apple/callback`, with an HTTPS origin. Production requires the origin `https://api.pressay.ai`.

### Text model profiles

- Set `REASONING_EFFORT` on a numbered Bedrock block where the model supports it, for example `PRESSAY_LLM_1_REASONING_EFFORT`.
- `PRESSAY_LLM_BOUNDED_MODEL` and `PRESSAY_LLM_BOUNDED_REASONING_EFFORT` override the short-context model and reasoning. Unspecified overrides inherit the primary settings.
- With unnumbered settings, `PRESSAY_LLM_FULL_RACE_MODEL` enables a second full-context branch. `PRESSAY_LLM_FULL_RACE_REASONING_EFFORT` optionally overrides its reasoning setting.
- `PRESSAY_LLM_FULL_RACE_BAILIAN_MODEL` enables the third full-context branch, which always uses Bailian. When enabled, set `PRESSAY_LLM_FULL_RACE_BAILIAN_BASE_URL` explicitly. This URL follows the same [workspace restriction](#bailian-base-url-restriction) as the primary provider. Set `PRESSAY_LLM_FULL_RACE_BAILIAN_API_KEY` to use a dedicated key, or omit it to use `PRESSAY_LLM_API_KEY`.

### File speech recovery

File speech is available in the global realm with an independent ElevenLabs `PRESSAY_SPEECH_FILE_API_KEY`. Pressay fixes the provider, model, and region to ElevenLabs, `scribe_v2`, and `us`.

### Mail delivery options

`PRESSAY_MAIL_DIRECTMAIL_SMTP_PORT` defaults to `465`. To use DirectMail as a fallback for a Resend primary, supply the DirectMail settings and set `PRESSAY_MAIL_FALLBACK_PROVIDER=directmail`.

### Stripe billing

Stripe billing is disabled by default and is available in the global realm. To enable it, set `PRESSAY_BILLING_ENABLED=true`. Supply `PRESSAY_STRIPE_ACCOUNT_ID`, `PRESSAY_STRIPE_SECRET_KEY`, `PRESSAY_STRIPE_WEBHOOK_SECRET`, `PRESSAY_STRIPE_PAYMENT_METHOD_CONFIGURATION_ID`, and `PRESSAY_STRIPE_PORTAL_CONFIGURATION_ID`.

`PRESSAY_STRIPE_ENVIRONMENT` defaults to `live` in production and `sandbox` otherwise. When configuring Stripe in staging, set `sandbox` explicitly. Use matching account credentials and webhook secrets. Checkout always uses automatic tax. Inactive tax settings prevent new purchases. To enable recurring Alipay, set `PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED=true` and supply a separate `PRESSAY_STRIPE_MONTHLY_PAYMENT_METHOD_CONFIGURATION_ID`.

### Store billing

Store billing is disabled by default and is available in the global realm. Set `PRESSAY_STORE_BILLING_APPLE_ENABLED=true` or `PRESSAY_STORE_BILLING_GOOGLE_PLAY_ENABLED=true` for the desired store.

- Shared credentials use `PRESSAY_REVENUECAT_PROJECT_ID`, `PRESSAY_REVENUECAT_SECRET_KEY`, `PRESSAY_REVENUECAT_WEBHOOK_AUTHORIZATION`, and `PRESSAY_REVENUECAT_WEBHOOK_SIGNING_SECRET`.
- Apple binds `PRESSAY_REVENUECAT_APPLE_APP_ID` with `PRESSAY_REVENUECAT_APPLE_PUBLIC_KEY`.
- Google Play binds `PRESSAY_REVENUECAT_GOOGLE_APP_ID` with `PRESSAY_REVENUECAT_GOOGLE_PUBLIC_KEY`. `PRESSAY_STORE_BILLING_GOOGLE_PLAY_PACKAGE_NAME` defaults to `com.deepflywheel.pressay`; development can use `com.deepflywheel.pressay.dev`.

## Store review accounts

For ordinary self-hosting, omit all six review settings. This leaves review sign-in and its billing sandbox disabled while regular email sign-in remains available.

To enable review identities in a production instance outside staging, set all three pairs together:

- iOS uses `PRESSAY_STORE_REVIEW_IOS_EMAIL` and `PRESSAY_STORE_REVIEW_IOS_OTP`.
- Google Play uses `PRESSAY_STORE_REVIEW_GOOGLE_PLAY_EMAIL` and `PRESSAY_STORE_REVIEW_GOOGLE_PLAY_OTP`.
- HarmonyOS (Huawei AppGallery) uses `PRESSAY_STORE_REVIEW_HARMONYOS_EMAIL` and `PRESSAY_STORE_REVIEW_HARMONYOS_OTP`.

Supplying any one setting requires all six. Use three distinct valid email addresses and three distinct six-digit codes. Keep leading zeroes. Review sign-in uses the configured code without sending mail. Development and staging leave these identities disabled. The official release preflight requires all three pairs.

## Release packaging and website

The developer documentation is a separate Astro Starlight app in `apps/docs`. Run `pnpm --filter @pressay/docs run dev` for a local preview or `pnpm --filter @pressay/docs run build` to generate the static site. The website release mounts this output at `/docs/`, including the localized pages, search index, and sitemap.

The product can also assemble a release package independently of the deployment target. The ECS deployment entry point accepts a target JSON file through `DF_PRESSAY_DEPLOYMENT_TARGET` with a `dockerfile` path relative to that JSON file, or an absolute path. The release transaction accepts an absolute site deployment module path through `DF_PRESSAY_SITE_DEPLOYMENT`. Set `releaseStore.bucket`, `releaseStore.siteBucket`, and `releaseStore.lockBucket` in the target configuration before publishing artifacts. Authorized cloud credentials are required for production deployment.

The site module exports `createKeyValueStore`, `assertKvsCapacity`, `KVS_RELEASE_ESTIMATE_BYTES`, `stageSite`, `activateSite`, `rollbackSite`, and `pruneSiteRoutes`. Deployments that supply a SHA-256 configuration fingerprint through `DF_PRESSAY_DEPLOYMENT_FINGERPRINT` record it on the backend image and use it to check compatibility for subsequent client-only or website-only releases.

Set `PRESSAY_IOS_ASSOCIATED_APP_ID` to your signed iOS application identifier
when building the website for Universal Links. An unconfigured site serves
an empty association list.
