# Contributing to Pressay

Use the [local setup](README.md#build-and-run-locally) to start the server, then run the
app or package checks for your change. See the [architecture guide](docs/architecture.md)
for the workspace boundaries and data flow.

Open an issue to discuss changes that affect multiple clients or the API. For
a bug, include the Pressay version, OS, reproduction steps, and the expected
and actual behavior. Use synthetic text and audio in examples. Follow the
[security policy](SECURITY.md) for issues that need private handling.

## Language

Write repository documentation and code comments in English. Use English for
both the title and body of every Git commit and pull request. Keep the English, Simplified Chinese,
and Traditional Chinese guides in `apps/docs` aligned when changing shared
procedures. Use the language required by the product or test for runtime prompts,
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

GitHub runs a lightweight PR check for patch whitespace and Git object
connectivity. For changes beyond documentation, it also verifies the frozen
lockfile and checks the changed files supported by the web formatter.
Documentation-only changes skip dependency installation.

Run the affected builds, unit tests, and native checks locally. For server
changes, run `pnpm run verify:repository` and follow the
[server startup checks](README.md#build-and-run-locally). Install FFmpeg for
server audio probe tests. In the PR, record what you ran, the platforms you
verified, and any checks you need a maintainer to run. Maintainers use the
local verification tooling for full cross-platform and release checks,
including desktop E2E, visual regression, packaging, and signing.

### Preparing several pull requests

Run independent focused tests in parallel in separate checkouts. After
`git fetch origin main`, run
`node scripts/verification/pr/rehearse.mjs first-ref second-ref` with local
candidate refs in delivery order. This checks cumulative merges and patch
whitespace in a temporary Git object directory. A stale first candidate or
a moving baseline fails the rehearsal. The output identifies each candidate
and the predicted tree. Recheck the next candidate against the updated main
after each merge. Each pull request still needs its own current GitHub checks.

## Dependency updates

For patch and minor updates, run `pnpm update -r` in a fresh checkout to resolve
within the ranges already declared in the workspace. Use dependency exclusion
patterns for updates tracked separately. Review both the manifests and
`pnpm-lock.yaml`, then verify the affected apps and packages.

Install the full workspace when checking desktop dependency updates. pnpm can
install multiple instances of the same Vite version for different Node type
versions. The `vite-plugin-electron` package extension in `pnpm-workspace.yaml`
declares its Vite peer so the plugin and the desktop app share the same instance.
When updating the plugin, check whether its own manifest declares the peer.

```sh
pnpm install --frozen-lockfile
pnpm run build:packages
DF_BUILD_CACHE=off pnpm --filter @pressay/desktop run typecheck
pnpm --filter @pressay/desktop run test
```

The React Native Worklets package extension declares the Babel generator and
traversal modules used by its plugin. Run `pnpm --filter @pressay/mobile run
test:android` after Babel or Worklets updates to verify the keyboard bundle.
