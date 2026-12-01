import fs from 'node:fs';
import path from 'node:path';
import { runLibraryBuild } from './library-build.mjs';

export function typecheckComponents(workspaceRoot) {
  const components = new Map();
  for (const section of ['apps', 'packages']) {
    const parent = path.join(workspaceRoot, section);
    if (!fs.existsSync(parent)) continue;
    for (const entry of fs
      .readdirSync(parent, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory()) continue;
      const packageRoot = path.join(parent, entry.name),
        file = path.join(packageRoot, 'package.json');
      if (!fs.existsSync(file)) continue;
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (components.has(manifest.name)) throw new Error(`重复 workspace 包：${manifest.name}`);
      components.set(manifest.name, { packageRoot, manifest });
    }
  }
  return components;
}
export function typecheckDependencyPlan(components, names, { allowSourceOnly = false } = {}) {
  const completed = new Set(),
    visiting = new Set(),
    plan = [];
  const visit = (name) => {
    if (completed.has(name)) return;
    if (visiting.has(name)) throw new Error(`类型检查依赖循环：${name}`);
    const component = components.get(name);
    if (
      !component ||
      (!component.manifest.dfLibraryBuild &&
        (!allowSourceOnly || component.manifest.scripts?.build))
    )
      throw new Error(`类型检查依赖不是已登记库：${name}`);
    visiting.add(name);
    const manifest = component.manifest;
    for (const [dependency, spec] of Object.entries({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.optionalDependencies,
    }))
      if (spec.startsWith('workspace:')) visit(dependency);
    visiting.delete(name);
    completed.add(name);
    if (manifest.dfLibraryBuild) plan.push(component);
  };
  for (const name of names) visit(name);
  return plan;
}
export async function prepareTypecheckDependencies({
  repositoryRoot,
  packageRoot,
  names,
  env = process.env,
}) {
  if (!names?.length) return;
  let workspaceRoot = packageRoot;
  while (!fs.existsSync(path.join(workspaceRoot, 'pnpm-workspace.yaml'))) {
    const parent = path.dirname(workspaceRoot);
    if (parent === workspaceRoot) throw new Error('类型检查依赖缺少 workspace');
    workspaceRoot = parent;
  }
  const plan = typecheckDependencyPlan(typecheckComponents(workspaceRoot), names);
  for (const component of plan)
    await runLibraryBuild({ repositoryRoot, packageRoot: component.packageRoot, env });
}
