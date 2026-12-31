# Verification

Run commands from the repository root after installing the pinned toolchain and workspace dependencies.

| Command                 | Purpose                                                                                                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm verify`           | Check the committed PR against the merge base with origin/main. The CI dispatcher supplies the exact range when available. Without a usable diff, run all PR checks.                                                         |
| `pnpm verify:release`   | Check the release environment, application regressions, native QA builds, browser and host tests, and release probes. The release transaction supplies the platform list before packaging and a frozen candidate afterwards. |
| `pnpm verify:benchmark` | Compare a dataset with its baseline using the benchmark runner.                                                                                                                                                              |

Use a clean checkout. Unscoped PRs include all workspace applications, repository tests, Android instrumentation, both HarmonyOS bundles, iOS XCTest, Windows helper checks and macOS guest tests. No command-line switch can narrow a PR.

The PR runner computes the union of all changes between its base and candidate, including both sides of renames. It checks both dependency graphs for consumers. Unknown paths and global inputs select the complete PR plan. A scoped PR checks formatting against the base. Changes to the formatter itself still require the full check.

A documentation-only root README change runs formatting and repository tests. A change to a product-level server test runs the entire product regression suite. Selected release orchestration scripts run the release suite, repository tests and desktop packaging checks. Attestation changes always include mobile and desktop bundle analysis. These rules combine with application and dependency changes.

Only scoped PR plans use the following reductions. An unscoped PR always runs the complete suites, including the four Android ABIs, browser matrices and both desktop guests.

- Store listing translations run the mobile localization, lint, type and coverage checks plus release regressions. Generated mobile UI translations also rebuild both mobile bundle sets and the HarmonyOS entries. Other mobile edits restore the normal platform selection.
- A desktop version-only update requires comparing both manifests. It keeps desktop packaging and all desktop E2E scenarios. Isolated help and contact changes use the Hub suite, including launch, sign-in, input, appearance, scrolling, modes and updates. Changes to shared runtime code restore the corresponding native gates.
- Web home and transaction pages keep all authentication, billing, download and language journeys. Home changes include the complete home matrix. A mixed or unclassified Web diff retains the complete browser suite.

Combined runs check Admin and Mobile localization in their app gates. Desktop reuses the stricter release localization pass from preflight. Standalone preflight and release still perform their own checks. The Server coverage suite initializes a private empty PostgreSQL template on macOS. Each database gets its own data files, port and real migration sequence.

## Development startup

The workspace dev commands check the installed pnpm lockfile and direct dependency versions before starting the apps. This includes each consumer of a local release archive. A mismatch triggers a frozen install and a second check. Startup stops if either fails. Resolve manifest and lockfile conflicts together. The launcher never updates the lockfile.

Restart the dev session after changing dependencies. A running process can retain an earlier bundle. The doctor and stop commands do not install dependencies.

## Host requirements

- Server tests use FFmpeg with libopus and real temporary PostgreSQL databases. Mobile tests need CMake, CTest and the platform tools. Check that Python on PATH can run the installed Emscripten compiler.
- Scoped Android instrumentation build for the selected emulator ABI. Unscoped PRs and release builds keep all four ABIs. Combined Gradle runs include unit tests and the release-signing guard. The emulator uses its own data directory.
- HarmonyOS always builds both JS entries. Set `DEVECO_SDK_HOME` and follow the [native setup](mobile-platforms.md) to also build the HAP. A bundle-only run provides no native HAP evidence.
- The Windows helper runs first. Desktop guests remain mutually exclusive with simulator and browser work. Browser tests and iOS may overlap. The Windows dependency probe can overlap local preflight checks.

## Repeating a check

PR summaries under `artifacts/ci/<head>/summary.json` contain the selected scope, planned steps and elapsed times. Compare the same base, host, SDKs and cache state. Measure elapsed time directly because overlapping step durations cannot be summed.

Prettier uses a content cache keyed by the lockfile and formatter configuration. Set `DF_PRESSAY_PR_FRESH=1` to bypass PR check receipts and the formatter cache. Site builds are shared only within one verification run, after checking the checkout and output contents. Missing, dirty or damaged inputs cause a rebuild. Standalone browser tests build their own site. Host tests, coverage and bundle checks run for every selected target.

### Test dependency caches

On macOS, Android instrumentation and simulator XCTest can reuse verified static libraries under `~/.cache/deepflywheel/pressay-ci/libraries`. The keys cover the recipe, source pins, toolchain and target. The simulator word-count build also hashes the native source and data generator. Consumers verify the output file tree before linking. Device and distribution builds do not accept test receipts. Set `DF_BUILD_CACHE=off` to bypass these cross-checkout imports. Pods, DerivedData, Gradle state and CMake work directories stay local.

A stopped, proven E2E dependency image can seed another checkout through an APFS copy in `~/.cache/deepflywheel/pressay-ci/guests`. The identity binds the original stopped base and the checkout copy. A changed local base gets its own identity. The runner still validates guest dependencies, mirrors current sources, checks the mirror and executes the tests on a disposable clone. The shared snapshot is never booted. These caches can be removed when verification is idle.

## Isolated macOS checks

On a Mac configured for isolated verification, an unscoped PR runs the Windows helper, macOS host and desktop E2E checks in sequence. Missing required images fail the gate. Keep personal accounts and credentials out of the guests.

| Stopped Tart base    | vCPUs |    RAM |   Disk | Disposable runner        |
| -------------------- | ----: | -----: | -----: | ------------------------ |
| `df-macos-host-base` |     4 |  8 GiB |  64 GB | `df-macos-host-run-<id>` |
| `df-macos-e2e-base`  |     6 | 16 GiB | 100 GB | `df-macos-e2e-run-<id>`  |

On Apple silicon with Tart, APFS and the project dependencies installed, provision the bases once per user. Both use the Cirrus Labs macOS Sequoia base with the Tart guest agent. Run these commands separately and wait for each to finish.

```sh
pnpm run ops:host-vm:provision --stage=setup
pnpm run ops:e2e-vm init-base --yes
```

If setup requests Accessibility access, follow the prompt **inside the host test guest** and run `pnpm run ops:host-vm:provision --stage=finish` before proceeding. The helper must pass its event probe. Do not grant the physical Mac's Terminal control of the desktop.

The stopped bases live in `~/.tart`. After provisioning, run `node scripts/development/prepare-test-machines.mjs macos` in each existing checkout. Installation prepares new checkouts. APFS copies under `artifacts/tart` have distinct MAC addresses. Formal runs discard their runners and may retain a validated dependency cache in the checkout. An E2E run without a matching local or shared image includes cache creation. Use `pnpm run ops:e2e-vm doctor` to inspect the channel.
