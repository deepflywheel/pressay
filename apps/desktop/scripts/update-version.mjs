import { assertDistributionVersion } from '../../../scripts/distribution/distribution-version.mjs';

export function assertPackageVersion(version) {
  return assertDistributionVersion(version);
}

export function nextUpdateVersion(version) {
  const [major, minor, patch] = assertPackageVersion(version).split('.');
  return `${major}.${minor}.${BigInt(patch) + 1n}`;
}
