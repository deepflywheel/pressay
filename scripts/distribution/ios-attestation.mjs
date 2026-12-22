import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./transaction/attestation.mjs', import.meta.url));

export function checkIosAttestation({ reportOnly = false } = {}) {
  const args = [cli, 'check', '--platforms', 'ios'];
  if (reportOnly) args.push('--report');
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`iOS manual attestation failed (${result.signal ?? result.status})`);
  }
}
