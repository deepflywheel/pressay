#!/usr/bin/env node

import { existsSync } from 'node:fs';
import path from 'node:path';

export default async function prepareNativeResources(context) {
  if (context.electronPlatformName !== 'win32') return;
  for (const file of [
    'resources/native/pressay-windows-helper.exe',
    'resources/native/pressay-opusenc.dll',
  ]) {
    const helper = path.join(context.appOutDir, file);
    if (!existsSync(helper)) throw new Error(`Windows 打包目录缺少原生资源：${helper}`);
    const signed = await context.packager.signIf(helper);
    if (!signed) throw new Error(`Windows 原生资源未完成 Authenticode 签名：${helper}`);
  }
}
