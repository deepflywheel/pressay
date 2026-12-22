# Bundle platform scope

## Dependency resolution

- Inputs:
  - `pnpm-lock.yaml`
  - `pnpm-workspace.yaml`
  - `package.json`
  - `.npmrc`

## Applications

### Mobile

- Directory: `apps/mobile`
- Platforms: iOS, Android, HarmonyOS
- Additional inputs:
  - `theme/discord.css`
  - `scripts/theme/generate.mjs`
- Excluded from bundles:
  - `apps/mobile/*.md`: Documentation.
  - `apps/mobile/.gitignore`: Version control configuration.
  - `apps/mobile/.watchmanconfig`: File watching for local development.
  - `apps/mobile/vitest.config.ts`: Unit test configuration.
  - `apps/mobile/scripts/verification/**`: Verification entry points and test fixtures.
  - `apps/mobile/scripts/store/ios-review/**`: Pre-release checks for iOS requirements, run against source and the archive.
  - `apps/mobile/scripts/store/release-ios.mjs`: iOS archive and upload entry point. It selects signing and upload parameters.
  - `scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs`: Release signing keychain and xcodebuild signing arguments.
  - `apps/mobile/store/app-store/{en-US,zh-Hans,zh-Hant}.json`: App Store listing copy.
  - `apps/mobile/store/app-store/{age-rating,privacy,review,screenshots}.json`: Store disclosures and review materials.
  - `apps/mobile/store/play-store/**`: Google Play listing metadata.
- iOS only:
  - `apps/mobile/ios/**`
  - `apps/mobile/scripts/*ios*`
  - `apps/mobile/scripts/store/*ios*`
  - `apps/mobile/scripts/store/*app-store*`
- Android only:
  - `apps/mobile/android/**`
  - `apps/mobile/scripts/*android*`
  - `apps/mobile/scripts/store/*android*`
- HarmonyOS only:
  - `apps/mobile/harmony/**`
  - `apps/mobile/metro.harmony.config.js`

### Desktop

- Directory: `apps/desktop`
- Platforms: macOS, Windows
- Additional inputs:
  - `theme/discord.css`
  - `scripts/artwork/discord-colors.generated.ts`
  - `scripts/distribution/packaging/finalize-dmg.mjs`
  - `scripts/artwork/generate-dmg-artwork.mjs`
  - `scripts/artwork/generate-app-icons.mjs`
- Excluded from bundles:
  - `apps/desktop/native/fake-helper/**`: Helper substitute for tests.
  - `apps/desktop/electron-builder.update-smoke.mjs`: Packaging configuration for update smoke tests.
  - `apps/desktop/electron-builder.windows-test.mjs`: Packaging configuration for offline Windows tests.
  - `apps/desktop/playwright*.config.ts`: End-to-end test configuration.
  - `apps/desktop/vitest*.ts`: Unit test configuration.
  - `apps/desktop/vite.web-assets.config.mts`: Development configuration for previewing the interface in a browser.
  - `apps/desktop/e2e/**`: End-to-end tests.
  - `apps/desktop/scripts/verification/*probe*`: Verification probes.
  - `apps/desktop/scripts/windows-package/run-windows-package-probe.mjs`: Windows installation probe.
  - `apps/desktop/scripts/ui-review/**`: Screenshot tools for UI review.
  - `apps/desktop/scripts/verification/verify-test-collection.mjs`: Checks that the test runner discovers the expected tests.
- macOS only:
  - `apps/desktop/native/mac-helper/**`
  - `apps/desktop/native/mac-panel/**`
  - `apps/desktop/scripts/mac-package/**`
  - `apps/desktop/scripts/dev/*mac*`
  - `scripts/distribution/packaging/finalize-dmg.mjs`
  - `scripts/artwork/generate-dmg-artwork.mjs`
- Windows only:
  - `apps/desktop/native/windows-helper/**`
  - `apps/desktop/scripts/windows-package/**`
  - `apps/desktop/scripts/verification/*win*`

### Website

- Directory: `apps/web`
- Platforms: Website
