import fs from 'node:fs';
import path from 'node:path';

export const DEVLOG_PRODUCT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type DevlogPathResolution = {
  dir: string;
  productId: string | null;
  repositoryRoot: string;
  source: 'explicit' | 'product' | 'shared';
};

export function findDevlogProductRoot(startDir: string): string | null {
  return findAncestor(startDir, (directory) =>
    fs.existsSync(path.join(directory, '.product-root')),
  );
}

export function findDevlogRepositoryRoot(startDir: string): string | null {
  return findAncestor(startDir, (directory) => fs.existsSync(path.join(directory, '.git')));
}

export function resolveDevlogPath(
  options: {
    explicitDir?: string;
    startDir?: string;
  } = {},
): DevlogPathResolution {
  const startDir = path.resolve(options.startDir ?? process.cwd());
  const repositoryRoot =
    inferRepositoryRoot(startDir) ?? findDevlogRepositoryRoot(startDir) ?? startDir;
  if (options.explicitDir && options.explicitDir !== 'dev-logs') {
    return {
      dir: path.resolve(startDir, options.explicitDir),
      productId: null,
      repositoryRoot,
      source: 'explicit',
    };
  }

  const shared = (): DevlogPathResolution => ({
    dir: path.join(repositoryRoot, 'packages', 'devlog', 'artifacts', 'devlogs'),
    productId: null,
    repositoryRoot,
    source: 'shared',
  });
  const productRoot = findDevlogProductRoot(startDir);
  if (!productRoot || !isPathInside(repositoryRoot, productRoot)) return shared();

  const productId = readProductId(productRoot);
  if (!productId) return shared();
  return {
    dir: path.join(repositoryRoot, 'products', productId, 'artifacts', 'devlogs'),
    productId,
    repositoryRoot,
    source: 'product',
  };
}

export function resolveNodeDevlogDir(
  dir: string | undefined = 'dev-logs',
  startDir = process.cwd(),
): string {
  return resolveDevlogPath({
    ...(dir ? { explicitDir: dir } : {}),
    startDir,
  }).dir;
}

function readProductId(productRoot: string): string | null {
  try {
    const value = fs.readFileSync(path.join(productRoot, '.product-root'), 'utf8').trim();
    return DEVLOG_PRODUCT_ID_PATTERN.test(value) ? value : null;
  } catch {
    return null;
  }
}

function findAncestor(startDir: string, predicate: (directory: string) => boolean): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (predicate(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function inferRepositoryRoot(startDir: string): string | null {
  const codeRoot = findAncestor(
    startDir,
    (directory) =>
      path.basename(directory) === 'code' &&
      ['products', 'packages'].includes(path.basename(path.dirname(path.dirname(directory)))),
  );
  return codeRoot ? path.resolve(codeRoot, '../../..') : null;
}

function isPathInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
