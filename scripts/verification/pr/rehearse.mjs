import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Predict conflicts in delivery order. No checkout, refs, index or verification receipts are written.
export function rehearse(refs, cwd = path.resolve(import.meta.dirname, '../../..')) {
  if (!refs.length) throw new Error('Provide at least one candidate ref.');
  const env = { ...process.env };
  const git = (...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (ref) => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
  const main = () => git('ls-remote', '--exit-code', 'origin', 'refs/heads/main').split('\t')[0];
  const base = main();
  if (commit('refs/remotes/origin/main') !== base)
    throw new Error('Fetch origin/main and rehearse again.');
  const candidates = refs.map(commit);
  const existing = git('rev-parse', '--path-format=absolute', '--git-path', 'objects');
  env.GIT_ALTERNATE_OBJECT_DIRECTORIES = [existing, env.GIT_ALTERNATE_OBJECT_DIRECTORIES]
    .filter(Boolean)
    .join(path.delimiter);
  const temporary = mkdtempSync(path.join(tmpdir(), 'pressay-merge-'));
  env.GIT_OBJECT_DIRECTORY = temporary;
  try {
    let tip = base;
    const steps = candidates.map((head, index) => {
      let tree;
      try {
        tree = git('merge-tree', '--write-tree', tip, head).split('\n')[0];
        git('diff', '--check', tip, tree);
      } catch (error) {
        throw new Error(
          `Cannot combine ${refs[index]} at position ${index + 1}\n${error.stdout || error.message}`,
          { cause: error },
        );
      }
      const includesBase = git('merge-base', base, head) === base;
      // Keep synthetic ancestors local to the temporary object directory.
      tip = git('commit-tree', tree, '-p', tip, '-p', head, '-m', 'Local merge rehearsal');
      return { ref: refs[index], head, includesBase, tree };
    });
    if (main() !== base || refs.some((ref, i) => commit(ref) !== candidates[i]))
      throw new Error('A ref changed during rehearsal. Fetch and retry.');
    return { base, steps };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const result = rehearse(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  if (!result.steps[0].includesBase) {
    console.error('Update the first candidate to the current main before submitting.');
    process.exitCode = 1;
  }
}
