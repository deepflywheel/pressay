import { execFileSync } from 'node:child_process';
import path from 'node:path';

/** Every official product entry runs the same strict localization check before any signature, build, or upload. */
export function runLocalizationReleaseGate(appRoot) {
  execFileSync(
    process.execPath,
    [path.join(appRoot, 'scripts/localization/check-localizations.mjs'), '--release'],
    { cwd: appRoot, stdio: 'inherit' },
  );
}
