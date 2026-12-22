# Verification

Run commands from the repository root after installing the pinned toolchain and workspace dependencies.

| Entry                               | What runs                                                                                                                           |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run verify`                   | Formatting, product and release regressions, devlog replay, all workspace libraries and applications, repository tests              |
| `pnpm run verify --profile full`    | Dependency preparation, preflight, all daily checks, browser E2E, iOS XCTest, macOS host, Windows helper, desktop E2E and HarmonyOS |
| `pnpm run verify --profile native`  | Native QA builds and iOS host checks                                                                                                |
| `pnpm run verify --profile release` | Release environment, preflight, selected application and host checks, and platform-specific release probes                          |

The PR runner computes the union of all changes between its base and candidate, including both sides of renames. It checks both dependency graphs for consumers. Unknown paths and global inputs select the complete PR plan. A scoped PR checks formatting against the base. Changes to the formatter itself still require the full check.

A documentation-only root README change runs formatting and repository tests. A change to a product-level server test runs the entire product regression suite. Selected release orchestration scripts run the release suite, repository tests and desktop packaging checks. Attestation changes always include mobile and desktop bundle analysis. These rules combine with application and dependency changes.

## Host requirements

- Server tests use FFmpeg with libopus and real temporary PostgreSQL databases. Mobile tests need CMake, CTest and the platform tools. Check that Python on PATH can run the installed Emscripten compiler.
- Daily and scoped Android instrumentation build for the selected emulator ABI. Full CI and release builds keep all four ABIs. Combined Gradle runs include unit tests and the release-signing guard. The emulator uses its own data directory.
- HarmonyOS always builds both JS entries. Set `DEVECO_SDK_HOME` and follow the [native setup](mobile-platforms.md) to also build the HAP. A bundle-only run provides no native HAP evidence.
- Windows runs independently of the Apple and browser workloads. Desktop guests remain mutually exclusive with simulator and browser work. Browser tests and iOS may overlap.

## Repeating a check

Full CI prints per-gate timings as `[full-step]`. PR summaries under `artifacts/ci/<head>/summary.json` contain the selected scope, planned steps and elapsed times. Compare the same base, host, SDKs and cache state. Measure elapsed time directly because overlapping step durations cannot be summed.

Prettier uses a content cache keyed by the lockfile and formatter configuration. Set `DF_PRESSAY_PR_FRESH=1` to bypass PR check receipts and the formatter cache. Site builds are shared only within one verification run, after checking the checkout and output contents. Missing, dirty or damaged inputs cause a rebuild. Standalone browser tests build their own site. Host tests, coverage and bundle checks run for every selected target.
