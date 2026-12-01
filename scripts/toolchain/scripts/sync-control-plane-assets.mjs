#!/usr/bin/env node
import { discoverProducts, resolveProduct } from './product-integration.mjs';

import fs from 'node:fs';
import path from 'node:path';
export function* findDerivedAssetDrift(root, assets) {
  for (const asset of assets) {
    const source = fs.readFileSync(path.join(root, asset.source));
    const targetPath = path.join(root, asset.target);
    const target = fs.existsSync(targetPath) ? fs.readFileSync(targetPath) : null;
    if (!target?.equals(source)) yield { asset, source, targetPath };
  }
}

if (import.meta.main) {
  const gitRoot = path.resolve(import.meta.dirname, '../../..');
  const selectedProduct = process.argv
    .find((arg) => arg.startsWith('--product='))
    ?.slice('--product='.length);
  if (selectedProduct) resolveProduct(selectedProduct, gitRoot);
  const checkOnly = process.argv.includes('--check');
  const assets = discoverProducts(gitRoot)
    .filter((product) => !selectedProduct || product.id === selectedProduct)
    .flatMap((product) => product.config.assets ?? []);
  const drift = [];
  for (const { asset, source, targetPath } of findDerivedAssetDrift(gitRoot, assets)) {
    if (checkOnly) {
      drift.push(`${asset.target} <- ${asset.source}`);
    } else {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, source);
      console.log(`[product-assets] synced ${asset.target}`);
    }
  }

  if (drift.length > 0) {
    console.error('[product-assets] 检测到缺失或漂移的产品派生资产：');
    for (const item of drift) console.error(`- ${item}`);
    console.error(
      '运行 `node scripts/toolchain/scripts/sync-control-plane-assets.mjs --product=pressay` 同步派生文件。',
    );
    process.exitCode = 1;
  } else if (checkOnly) {
    console.log('[product-assets] OK：运行时派生资产与已登记源资产一致。');
  }
}
