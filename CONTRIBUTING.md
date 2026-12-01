# Contributing to Pressay

Use the [local setup](README.md#quick-start) to start the server, then run the
app or package checks for your change. See the [architecture guide](docs/architecture.md)
for the workspace boundaries and data flow.

Open an issue to discuss changes that affect multiple clients or the API. For
a bug, include the Pressay version, OS, reproduction steps, and the expected
and actual behavior. Use synthetic text and audio in examples. Follow the
[security policy](SECURITY.md) for issues that need private handling.

## Language

Write all documentation, comments (including source code comments), and Git
commit subjects and bodies in English. Use the language required by the product or test for runtime prompts,
user-facing text, and test data. Preserve archived release source snapshots
covered by integrity records byte for byte.

## Before opening a pull request

- Keep the change focused and describe its user impact and how you verified it.
- Run `pnpm format:check web` and the relevant native formatting check from
  the [formatter table](README.md#format-source).
- Run `pnpm run build:packages` after a fresh install or a shared package change.
  Then run `pnpm --filter <package> run test` for the affected package. For mobile
  TypeScript, use `pnpm --filter @pressay/mobile run test:ts`. Use the
  [mobile guide](apps/mobile/README.md) for native checks.
- For API or storage changes, update the affected clients, schemas, public
  behavior tests, and contributor documentation together. Maintainers also
  run conformance checks against the internal specifications.
- Regenerate derived files through their generators. Preserve the bytes of
  published migrations and archived release sources. Add a new migration for
  schema changes.

Public CI runs repository and application tests with local or synthetic
inputs. Desktop and mobile CI checks run on macOS. Install FFmpeg for the server audio probe tests. Maintainers run the platform-specific native, signing, and release
checks with the appropriate tooling.
