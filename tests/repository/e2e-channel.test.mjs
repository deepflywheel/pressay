import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPressayChannelRunArgs,
  createPressayGuestRunCommand,
} from '../../scripts/verification/e2e/desktop-execution.mjs';

test('正式桌面 E2E 仅在客机预热一次拖动所需的 Swift 模块，保留原测试命令', () => {
  const token = 'desktop-drag';
  const args = createPressayChannelRunArgs('/repo with spaces', token);
  const separator = args.indexOf('--');
  assert.deepEqual(args.slice(0, separator), [
    'run',
    '/repo with spaces',
    '--formal',
    '--build',
    'pnpm --dir apps/desktop run build:e2e',
    '--prewarm',
    "/usr/bin/swift -e 'import CoreGraphics; import Foundation'",
  ]);
  assert.deepEqual(args.slice(separator + 1), createPressayGuestRunCommand(token));
});
