#!/usr/bin/env node

import { assertCurrentWindowsPackage, windowsInstaller } from './windows-package-provenance.mjs';
import { writeCurrentWindowsInstallerChecksum } from './windows-installer-checksum.mjs';

const checksum = writeCurrentWindowsInstallerChecksum({
  installer: windowsInstaller,
  assertPackage: () => assertCurrentWindowsPackage('production'),
});
process.stdout.write(`[pressay] SHA-256 ${checksum}\n`);
