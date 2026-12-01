import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { executableSource, sourceFiles } from '../support/source-files.js';

/**
 * There can only be one host exit.
 *
 * "Automation does not touch the host." If each call point is self-aware, sooner or later, one will be missed. The manifestation of missing is
 * As it runs, the browser pops up and takes over the focus, or the user's clipboard is quietly overwritten—both are difficult to avoid.
 * Locate the specific line. Convert the constraint into a scan case, and the new direct adjustment will turn red the moment it is written.
 */

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');
const mainRoot = path.join(sourceRoot, 'main');
const gateway = path.join(mainRoot, 'system/host-gateway.ts');

/** Only the gateway itself can directly access these Electron host APIs. */
const RESTRICTED = [
  { pattern: /\bclipboard\s*\./, name: 'clipboard', use: 'hostGateway.writeClipboard' },
  {
    pattern: /\bshell\s*\.\s*openExternal\b/,
    name: 'shell.openExternal',
    use: 'hostGateway.openExternal',
  },
  {
    pattern: /\bgetCursorScreenPoint\b/,
    name: 'screen.getCursorScreenPoint',
    use: 'hostGateway.surfaceDisplay',
  },
];

describe('宿主出口边界', () => {
  // Main, preload, and renderer's TS/TSX/JS all enter the boundary; scanning only Main will cause TSX
  // Direct exit escapes under "Full Guard".
  const files = sourceFiles(sourceRoot).filter((file) => file !== gateway);

  for (const { pattern, name, use } of RESTRICTED) {
    it(`${name} 只能出现在 host-gateway 里`, () => {
      const offenders = files.filter((file) => pattern.test(executableSource(file)));

      expect(
        offenders.map((file) => path.relative(sourceRoot, file)),
        `这些文件直接调用了 ${name}；改用 ${use}，否则宿主中立运行时会绕过它去碰真实宿主`,
      ).toEqual([]);
    });
  }

  it('产品代码无法判断自己是否正在被自动化运行', () => {
    /**
     * The root of problems like backdoors lies in the fact that the product code contains a detectable statement like "Am I being tested?"
     * As long as it can be determined, it will definitely implement things like "skipping the actual delivery" and "returning to fixed permissions".
     * Branch, so the automated assertion is a path that only exists within automation.
     *
     * The only allowed runtime issue is "Can I touch the host?" The answer is determined solely by the host gateway and the proxy.
     */
    // The Profile boot layer certainly knows which Profile it is—its role is to adjudicate this matter.
    // The product logic after the guidance is constrained.
    const scanned = files.filter(
      (file) => !file.startsWith(path.join(mainRoot, 'runtime', 'profile-data') + path.sep),
    );
    const offenders = scanned.filter((file) => {
      const source = executableSource(file);
      return /\bisAutomationRuntime\b|\bautomated\b|PRESSAY_E2E(?!_USER_DATA_DIR)/.test(source);
    });

    expect(
      offenders.map((file) => path.relative(sourceRoot, file)),
      '产品代码不得识别自动化运行；需要不同宿主行为时走 isHostNeutralRuntime 与替身场景',
    ).toEqual([]);
  });

  it('网关自己覆盖了全部受限出口', () => {
    // Reverse guard: Remove an exit in the gateway while the call point remains, and the scan above remains green.
    const source = executableSource(gateway);

    expect(source).toContain('openExternal');
    expect(source).toContain('writeClipboard');
    expect(source).toContain('surfaceDisplay');
    expect(source).toContain('isHostNeutralRuntime');
  });
});
