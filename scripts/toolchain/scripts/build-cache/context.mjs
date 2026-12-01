import { pathToFileURL } from 'node:url';

export async function assertCacheContext(
  descriptor,
  { repositoryRoot, packageRoot, toolchain, env },
) {
  if (!descriptor) return;
  const { buildCacheContext } = await import(pathToFileURL(descriptor.file));
  const current = await buildCacheContext({ repositoryRoot, packageRoot, env });
  if (
    !current ||
    current.enabled === false ||
    JSON.stringify(current.toolchain ?? {}) !== JSON.stringify(toolchain) ||
    JSON.stringify(current.inputs ?? []) !== JSON.stringify(descriptor.inputs)
  )
    throw new Error('构建期间工具链或外部输入发生变化，拒绝复用缓存');
}
