import { privateInputRelativePath } from '../../../runtime/private-inputs.mjs';

/**
 * Manual confirmation input (the verification rules): Case registration, regression samples, and manual testing documents only change the determination of release access control.
 * Select the attestation range when there are changes; it is not an app, only runs access control tests and reverse checks for both ends.
 */
export const ATTESTATION_SCOPE = 'attestation';
export const ATTESTATION_LEDGER = 'ledgers/attestations.md';
export const PRESSAY_ATTESTATION_INPUTS = Object.freeze([
  'config/bundle-scope.md',
  'config/manual-cases.md',
  'config/attestation-regressions.md',
  'acceptance/',
  'acceptance-support/',
  'config/acceptance-migration.json',
  ATTESTATION_LEDGER,
]);
export const isAttestationInput = (file) =>
  PRESSAY_ATTESTATION_INPUTS.some((input) => {
    const directory = input.endsWith('/');
    const logical = directory ? input.slice(0, -1) : input;
    const physical = privateInputRelativePath(logical);
    return directory
      ? file.startsWith(`${logical}/`) || file.startsWith(`${physical}/`)
      : file === logical || file === physical;
  });
