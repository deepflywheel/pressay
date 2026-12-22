import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';

test('鸿蒙依赖目录不参与应用检查，输入法源码和兼容层仍然检查', async () => {
  const lint = new ESLint({ cwd: fileURLToPath(new URL('../../', import.meta.url)) });
  for (const prefix of ['oh_modules', 'entry/oh_modules']) {
    assert.equal(
      await lint.isPathIgnored('apps/mobile/harmony/' + prefix + '/.ohpm/pkg/index.ts'),
      true,
    );
  }
  for (const bundle of ['bundle', 'keyboard']) {
    assert.equal(
      await lint.isPathIgnored(
        'apps/mobile/harmony/entry/src/main/resources/rawfile/' + bundle + '.harmony.js',
      ),
      true,
    );
  }
  for (const file of ['entry/src/main/ets/ime/ImeController.ts', 'js-polyfills/intl.js']) {
    assert.equal(await lint.isPathIgnored('apps/mobile/harmony/' + file), false);
  }
});
