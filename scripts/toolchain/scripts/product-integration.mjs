import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { localEnvironment } from '../../../scripts/runtime/local-environment.mjs';
export const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
export const codeRoot = repositoryRoot;
const require = createRequire(import.meta.url);
const assertProduct = (id) => {
  if (id !== 'pressay') throw new Error(`非 Pressay 产品：${id}`);
};
export function productPaths(id, root = repositoryRoot) {
  assertProduct(id);
  const code = '.';
  return { code, docs: 'docs', environment: 'env', artifacts: 'artifacts' };
}
export function discoverProducts() {
  return [
    {
      id: 'pressay',
      directory: productPaths('pressay').code,
      config: JSON.parse(fs.readFileSync(path.join(codeRoot, 'repository.json'), 'utf8')),
    },
  ];
}
export function resolveProduct(id) {
  assertProduct(id);
  return discoverProducts()[0];
}
export function channelProduct(channel, selected = process.env.DF_TEST_PRODUCT) {
  const product = resolveProduct('pressay');
  if ((selected && selected !== product.id) || !product.config.channels?.includes(channel)) {
    throw new Error(`Pressay 未声明测试通道 ${channel} 或 owner 不符`);
  }
  return product.id;
}
export function loadProductCapability(id, capability) {
  assertProduct(id);
  if (!/^[a-z][a-z0-9-]*$/u.test(capability)) throw new Error('非法能力');
  const file = path.join(codeRoot, 'scripts/repository', `${capability}.mjs`);
  return fs.existsSync(file) ? require(file).default : null;
}
export const productDirectories = () => ['pressay'];
export const publicEnvironmentDirectory = (id, root = repositoryRoot) =>
  productPaths(id, root).environment;
export const productProcessEnvironment = (id, source = process.env) => {
  assertProduct(id);
  return localEnvironment(source, codeRoot);
};
