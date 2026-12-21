# Architecture

`apps/` contains the product entry points. `packages/` contains shared
code and runtime contracts. `scripts/` contains build, verification, and
release tooling. See [Brand assets](brand.md) for the shared A2 symbol, W1.6 wordmark and platform exports.

| Workspace                                  | Responsibility                                                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| [Desktop](../apps/desktop)                 | Electron app with native macOS and Windows helpers for shortcuts, interaction with the active app, and text delivery. |
| [Mobile](../apps/mobile)                   | React Native host app, iOS Keyboard Extension, Android IME, and the HarmonyOS (RNOH) app and IME.                     |
| [Server](../apps/server)                   | Fastify API for accounts, speech sessions, billing, and service integrations.                                         |
| [Web](../apps/web)                         | Astro website, account entry points, and downloads.                                                                   |
| [Admin](../apps/admin)                     | Operator console backed by the server API.                                                                            |
| [Runtime contracts](../packages/contracts) | API schemas, endpoint definitions, and protocol fixtures shared by clients and server.                                |
| [Pro offers](../packages/billing-catalog)  | Current public Pro offers shared by the static pricing page and the billing API.                                      |
| [Speech client](../packages/speech-client) | Ticket hedging, connection deadlines, run ownership and fallback across clients.                                      |
| [Local storage](../packages/local-storage) | Client-side files, SQLite migrations, persisted version decisions and dictionary synchronization.                     |

## Mobile platforms

The mobile app shares its React Native code, keyboard UI, C/C++ cores, and
`packages/` across iOS, Android, and HarmonyOS. Each platform keeps its own
native layer: Swift, Kotlin, or ArkTS. Contract values reach those layers
only through generated copies. See [Mobile platforms](mobile-platforms.md)
for the layer map, the rules for placing new code, and the HarmonyOS parity
list.

## Voice and data flow

1. The desktop or mobile client handles microphone capture and opens a speech
   session with its configured server.
2. For supported direct transcription routes, the server issues scoped
   authorization and the client sends audio to a speech provider. The
   configured route determines which services receive audio.
3. The client receives transcription results. A configured text provider can
   process text for refinement, translation, or commands. The client
   delivers the result to the target input and manages local history and
   recording retention through its local storage.
4. If the provider stream or the text channel drops while the user is still
   speaking, the client reconnects on a fresh ticket and keeps the live
   preview going; the local recording is always complete. When the dropped
   stream lost audio and file recovery is allowed, the stop transcribes the
   whole recording instead. The rules live in
   `packages/contracts/src/common/speech-continuity.ts`; every client (desktop,
   the React Native app for iOS and HarmonyOS, the Android client, and the
   HarmonyOS keyboard) follows them.
5. The server stores account, entitlement, and service records in PostgreSQL.
   Local history schemas are documented in the
   [account SQLite schema](../packages/local-storage/SCHEMA.md).

The official desktop and store builds use the Pressay service. Development
builds can use a local server. Deploy a server with your own database and
provider credentials using the [deployment guide](deployment.md).
