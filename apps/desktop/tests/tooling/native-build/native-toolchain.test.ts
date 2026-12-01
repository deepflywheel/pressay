import { mkdtempSync, writeFileSync, rmSync, statSync, utimesSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { rememberToolchain } from '../../../scripts/native-build/native-toolchain.mjs';

describe('原生工具链版本探针复用', () => {
  it('工具未变时不启动版本命令；修改内容并保留 mtime、替换文件都重新探测', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pressay-toolchain-'));
    try {
      const tool = path.join(root, 'compiler'),
        record = path.join(root, 'record.json');
      writeFileSync(tool, 'first');
      let calls = 0;
      const probe = () => ({ version: ++calls });

      expect(rememberToolchain(record, [tool], probe)).toEqual({ version: 1 });
      expect(rememberToolchain(record, [tool], probe)).toEqual({ version: 1 });
      const stat = statSync(tool);
      writeFileSync(tool, 'other');
      utimesSync(tool, stat.atime, stat.mtime);

      expect(rememberToolchain(record, [tool], probe)).toEqual({ version: 2 });
      writeFileSync(path.join(root, 'replacement'), 'other');
      renameSync(path.join(root, 'replacement'), tool);

      expect(rememberToolchain(record, [tool], probe)).toEqual({ version: 3 });
      rmSync(tool);

      expect(() => rememberToolchain(record, [tool], probe)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('探测失败不留下可复用成功记录；损坏记录重新探测', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pressay-toolchain-'));
    try {
      const tool = path.join(root, 'compiler'),
        record = path.join(root, 'record.json');
      writeFileSync(tool, 'first');
      writeFileSync(record, 'broken');

      expect(() =>
        rememberToolchain(record, [tool], () => {
          throw new Error('probe failed');
        }),
      ).toThrow('probe failed');
      expect(rememberToolchain(record, [tool], () => ({ version: 'valid' }))).toEqual({
        version: 'valid',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
