import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { directoryDigest } from './pr/reuse.mjs';

const root = path.resolve(import.meta.dirname, '../..');

// A fresh invocation or a dirty checkout always rebuilds. Recheck the ignored
// output because another command can overwrite dist between coverage and E2E.
export function siteBuild(site, run, build, cwd = root) {
  if (!['web', 'docs'].includes(site)) throw new Error('Unknown site');
  if (!run) return build();
  const output = path.join(cwd, 'artifacts', site, 'build', 'dist');
  const receipt = path.join(output, '..', 'verification.json');
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  function identity() {
    try {
      if (git('status', '--porcelain', '--untracked-files=all')) return null;
      const hash = createHash('sha256').update(run).update(git('rev-parse', 'HEAD'));
      for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
        const file = path.join(cwd, 'apps', site, name);
        if (existsSync(file)) hash.update(name).update(readFileSync(file));
      }
      return hash.digest('hex');
    } catch {
      return null;
    }
  }
  const key = identity();
  if (!key) return build();
  try {
    const proof = JSON.parse(readFileSync(receipt, 'utf8'));
    if (proof.key === key && proof.output === directoryDigest(output)) {
      console.log('[site] Reusing verified ' + site + ' build');
      return;
    }
  } catch {
    /* Missing or damaged outputs must be rebuilt. */
  }
  build();
  if (identity() === key) {
    try {
      writeFileSync(receipt, JSON.stringify({ key, output: directoryDigest(output) }));
    } catch {
      /* An uncacheable build is still usable by its own tests. */
    }
  }
}

if (import.meta.main) {
  const site = process.argv[2];
  siteBuild(site, process.env.DF_PRESSAY_SITE_RUN, () =>
    execFileSync(
      'pnpm',
      ['--dir', 'apps/' + site, 'run', site === 'docs' ? 'build' : 'build:source'],
      {
        cwd: root,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      },
    ),
  );
}
