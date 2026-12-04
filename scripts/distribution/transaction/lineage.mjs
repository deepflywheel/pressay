import { spawnSync } from 'node:child_process';
import { historicalPaths } from '../../runtime/historical-paths.mjs';

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const hasCommit = (cwd, ref) => git(cwd, 'cat-file', '-e', `${ref}^{commit}`).status === 0;
const isAncestor = (cwd, ancestor, head) =>
  git(cwd, 'merge-base', '--is-ancestor', ancestor, head).status === 0;

/**
 * Locate the production commit relative to the release candidate.
 *
 * Releases made before this repository was split out ran from the parent organization's
 * repository, so their commits exist only there. The parent repository declares that history
 * through `DF_PRESSAY_BASELINE_ROOT` (its checkout) and `DF_PRESSAY_HISTORICAL_PATHS`
 * (`splitRef`, the last commit before the split, and `splitRoot`, the first commit of this
 * repository). A production commit outside this repository counts as an ancestor only when it is
 * an ancestor of the declared split commit and the candidate descends from the declared first
 * commit.
 *
 * Returns `{ kind: 'direct' }`, `{ kind: 'split', baselineRoot, splitRef, splitRoot }`, or null
 * when the production commit is not an ancestor of the candidate under either lineage.
 */
export function productionLineage(productionRef, head, { cwd, environment = process.env } = {}) {
  if (!/^[a-f0-9]{40}$/u.test(productionRef)) return null;
  if (hasCommit(cwd, productionRef))
    return isAncestor(cwd, productionRef, head) ? { kind: 'direct' } : null;
  const { splitRef, splitRoot } = historicalPaths(environment);
  const baselineRoot = environment.DF_PRESSAY_BASELINE_ROOT;
  if (!splitRef || !splitRoot || !baselineRoot) return null;
  if (!hasCommit(baselineRoot, productionRef) || !hasCommit(baselineRoot, splitRef)) return null;
  if (!isAncestor(baselineRoot, productionRef, splitRef)) return null;
  if (!hasCommit(cwd, splitRoot) || !isAncestor(cwd, splitRoot, head)) return null;
  return { kind: 'split', baselineRoot, splitRef, splitRoot };
}

/** Map repository-relative paths onto the layouts the parent organization's repository used before the split. */
export function historicalPathspecs(paths, environment = process.env) {
  const { codeRoots, documentRoot } = historicalPaths(environment);
  const roots = [
    ...new Set([documentRoot, ...codeRoots.filter((root) => root !== 'code')].filter(Boolean)),
  ];
  return roots.flatMap((root) => paths.map((file) => `${root}/${file}`));
}
