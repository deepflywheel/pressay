#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitRoot } from './state.mjs';
import { cleanLibraryOutput, libraryOutput } from '../../toolchain/scripts/library-output.mjs';

/**
 * Release build: tsc does not clean the output directory, delete or rename the source files
 * Old modules will be left in the dist folder and will be released as is during the release process. Before building, clear the output of each buildable package within the filter closure.
 * The product therefore comes only from the current source code.
 */
export function emptyBuildOutputs(
  projects,
  { repositoryRoot = gitRoot, implementationRoot = path.join(gitRoot) } = {},
) {
  const emptied = [];
  const owner = path.resolve(implementationRoot);
  if (owner !== path.resolve(repositoryRoot)) throw new Error('清理入口必须归属 Pressay workspace');
  for (const project of projects) {
    if (!project.manifest.scripts?.build) continue;
    const relative = path.relative(owner, path.resolve(project.path));
    if (!/^(?:apps|packages)\/[^/]+$/u.test(relative.split(path.sep).join('/'))) {
      throw new Error(`拒绝清理所属 workspace 之外的包：${project.name}`);
    }
    const library = libraryOutput(repositoryRoot, project.path, project.manifest.dfLibraryBuild);
    if (library) {
      if (cleanLibraryOutput(library).includes(library.dist)) emptied.push(library.dist);
      continue;
    }
    const externalApp = ['server', 'web', 'docs'].find(
      (name) => relative === path.join('apps', name),
    );
    const artifactDist = externalApp && path.join('artifacts', externalApp, 'build', 'dist');
    const dist = artifactDist ? path.resolve(owner, artifactDist) : path.join(project.path, 'dist');
    const stat = lstatSync(dist, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new Error(`dist 不允许符号链接：${dist}`);
    else if (stat.isDirectory()) {
      const resolved = realpathSync(dist);
      const allowed = artifactDist
        ? resolved === path.resolve(realpathSync(repositoryRoot), artifactDist)
        : resolved.startsWith(realpathSync(owner) + path.sep);
      if (!allowed) throw new Error(`dist 越过所属 workspace：${dist}`);
      rmSync(dist, { recursive: true, force: true });
    } else throw new Error(`${project.name} 的 dist 不是目录：${dist}`);
    emptied.push(dist);
  }
  return emptied;
}

const filterArgs = (filters) => filters.flatMap((filter) => ['--filter', filter]);

function pnpm(args, { capture = false } = {}) {
  const result = spawnSync('pnpm', [...args], {
    cwd: gitRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  if (result.error || result.status !== 0)
    throw new Error(`pnpm ${args.join(' ')} 失败（${result.status ?? result.error?.code}）`);
  return result.stdout;
}

function listWorkspaceProjects(filters) {
  return JSON.parse(
    pnpm([...filterArgs(filters), 'list', '--depth', '-1', '--json'], { capture: true }),
  ).map((project) => ({
    name: project.name,
    path: project.path,
    manifest: JSON.parse(readFileSync(path.join(project.path, 'package.json'), 'utf8')),
  }));
}

/** Use the same set of pnpm filters for clearing and building. The closures are resolved by pnpm, and do not manually copy the package list. */
export function cleanBuild(
  filters,
  {
    listProjects = listWorkspaceProjects,
    empty = emptyBuildOutputs,
    build = (selected) => pnpm([...filterArgs(selected), '--sort', '--if-present', 'run', 'build']),
  } = {},
) {
  if (!filters.length) throw new Error('发布构建至少需要一个 pnpm filter');
  empty(listProjects(filters));
  build(filters);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  cleanBuild(process.argv.slice(2));
}
