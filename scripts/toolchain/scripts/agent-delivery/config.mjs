import fs from 'node:fs';
import path from 'node:path';
import { sourceDependencyNames, publishedReferences } from '../dependency-references.mjs';
import {
  canonicalHistoricalCodePath,
  historicalPaths,
} from '../../../runtime/historical-paths.mjs';

const workspaceManifest = (file) =>
  /^(?:apps|packages)\/[^/]+\/package\.json$/u.test(canonicalHistoricalCodePath(file));
const workspacePaths = () => ['apps', 'packages', ...historicalPaths().codeRoots];

function workspacePackageFromManifest(repositoryPath, manifest) {
  return {
    name: manifest.name,
    directory: path.posix.dirname(repositoryPath),
    hasVerify: Object.hasOwn(manifest.scripts ?? {}, 'verify'),
    scripts: manifest.scripts ?? {},
    dependencies: sourceDependencyNames(manifest),
    releases: publishedReferences(path.posix.dirname(repositoryPath), manifest).map((p) => p.file),
  };
}

export function loadWorkspacePackages(gitRoot, trackedRepositoryPaths) {
  return [...new Set(trackedRepositoryPaths)]
    .filter(
      (repositoryPath) =>
        workspaceManifest(repositoryPath) && fs.existsSync(path.join(gitRoot, repositoryPath)),
    )
    .map((repositoryPath) =>
      workspacePackageFromManifest(
        repositoryPath,
        JSON.parse(fs.readFileSync(path.join(gitRoot, repositoryPath), 'utf8')),
      ),
    )
    .filter((workspacePackage) => workspacePackage.name);
}

export function loadRepositoryWorkspacePackages(gitRoot, runGit) {
  return loadWorkspacePackages(
    gitRoot,
    runGit([
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      ...workspacePaths(),
    ]).split('\0'),
  );
}

// The base-side workspace graph is directly read from the Git object. If the parsing of a single historical manifest fails, the package is skipped.
// Corresponding changes will roll back all products due to the lack of a prefix in the consumer graph. Only selection will be performed, not silent narrowing.
export function loadWorkspacePackagesAtRef(runGit, ref) {
  const listing = runGit(['ls-tree', '-r', '--name-only', '-z', ref, '--', ...workspacePaths()]);
  if (typeof listing !== 'string') {
    throw new Error('Git ls-tree 必须返回字符串');
  }
  return listing
    .split('\0')
    .filter(workspaceManifest)
    .map((repositoryPath) => {
      try {
        return workspacePackageFromManifest(
          repositoryPath,
          JSON.parse(runGit(['show', `${ref}:${repositoryPath}`])),
        );
      } catch {
        return null;
      }
    })
    .filter((workspacePackage) => workspacePackage?.name);
}
