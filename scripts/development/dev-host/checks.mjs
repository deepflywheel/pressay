import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A host check: `{ id, label, appliesTo, run(context) }`, where `appliesTo` lists the dev apps that
 * need it (server, web, admin, desktop) and `run` returns `{ status, detail?, fix? }`.
 * `fail` stops the dev command (it would certainly break later); `warn` is printed and dev goes on.
 */
export const ok = (detail) => ({ status: 'ok', ...(detail ? { detail } : {}) });
export const warn = (detail, fix) => ({ status: 'warn', detail, ...(fix ? { fix } : {}) });
export const fail = (detail, fix) => ({ status: 'fail', detail, ...(fix ? { fix } : {}) });

/** Run a probe command; never throws. `status` is null when the command could not start. */
export function runCommand(command, args, { timeout = 15_000 } = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout });
  return { status: result.error ? null : result.status, stdout: result.stdout ?? '' };
}

/** The age key file sops reads by default: ~/.config on Unix, %AppData% on Windows. */
export function defaultAgeKeyFile(
  environment = process.env,
  platform = process.platform,
  exists = fs.existsSync,
) {
  const unix = path.join(os.homedir(), '.config/sops/age/keys.txt');
  if (platform !== 'win32' || !environment.APPDATA || exists(unix)) return unix;
  return path.win32.join(environment.APPDATA, 'sops', 'age', 'keys.txt');
}

export const dockerCheck = {
  id: 'docker',
  label: 'Docker（本地 Postgres）',
  appliesTo: ['server'],
  run({ run }) {
    if (run('docker', ['info', '--format', '{{.ServerVersion}}']).status === 0) return ok();
    return fail(
      'Docker 未运行或未安装，本地 Postgres 无法启动。',
      '安装并启动 Docker Desktop（Windows / macOS）或 Docker Engine（Linux）。',
    );
  },
};

export const sopsKeyCheck = {
  id: 'sops-age-key',
  label: 'sops age 密钥（私有 ENV）',
  appliesTo: ['server', 'web'],
  run({ environment, platform, exists }) {
    // Without the private shell there is nothing encrypted to read.
    if (!environment.DF_PRESSAY_PRIVATE_ROOT || environment.SOPS_AGE_KEY) return ok();
    const file = environment.SOPS_AGE_KEY_FILE || defaultAgeKeyFile(environment, platform, exists);
    if (exists(file)) return ok();
    return warn(
      `SOPS cannot decrypt the private environment without an age key at ${file}.`,
      'Generate an age key pair locally. Keep the private key on this machine at that path or set SOPS_AGE_KEY_FILE to its location. Share only the public key to request access.',
    );
  },
};

export const commonChecks = [dockerCheck, sopsKeyCheck];
