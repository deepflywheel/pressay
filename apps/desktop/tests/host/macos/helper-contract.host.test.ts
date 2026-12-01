import { existsSync, mkdtempSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { desktopArtifacts, desktopRoot as appRoot } from '../../../scripts/desktop-artifacts.mjs';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import { helperContractCases } from '../../native/protocol/helper-contract-cases.js';

/**
 * Tier 3: The same set of contracts for the real helper side.
 *
 * This test case requires the host to acquire exclusive resources—actual AX queries, actual event taps (listenOnly).
 * Real foreground target, so no default acceptance, only runs in `pnpm run test:host`.
 * The only reason it exists is to pin the substitute to the real behavior; once both sides diverge, it turns red here first.
 *
 * Prerequisite: `pnpm run build:native`. Explicit failure occurs when the product is missing; no silent skipping is allowed.
 * "Skip" will make Tier 3 appear green all the time, even though it has never been executed.
 */
vi.mock('electron', () => ({ app: { getAppPath: () => appRoot } }));

const { NativeHelper, helperBinaryRelativePath } =
  await import('../../../src/main/system/native-helper.js');

// The product path only has the implementation version: the cases will drift if calculated again, and the manifestation of this drift is
// The error "Missing native helper artifacts" – it seems like the build wasn't completed, but actually, the path was copied incorrectly.
const binary = path.join(desktopArtifacts, ...helperBinaryRelativePath());

describe('helper 契约 · 真实 helper', () => {
  // Missing products must fail-closed, but only during actual execution: errors in the module/collection phase will cause
  // The cold checkout of the test-collection pre-check directly explodes, while the macOS-host access control will handle it first.
  // Build helper (host-vm HOST_BUILD_STEPS), never lacks outputs during execution.
  beforeAll(() => {
    if (!existsSync(binary)) {
      throw new Error(`缺少原生 helper 产物：${binary}；先运行 pnpm run build:native`);
    }
  });
  helperContractCases(() => new NativeHelper({ command: binary, args: [], entry: binary }));

  it('已授权隔离宿主必须真正装上 event tap', async () => {
    const helper = new NativeHelper({ command: binary, args: [], entry: binary });
    try {
      await helper.start();
      const permissions = await helper.permissions();

      expect(permissions.accessibility).toBe(true);
      await expect(helper.startKeyMonitor()).resolves.toBe(true);
    } finally {
      helper.stop();
    }
  });

  it('macOS 原生策略拒绝额外键、隐藏键名、保留 Esc、剔除残留键，且 Enter 观察切换后仍可触发快捷键', () => {
    const payload = JSON.parse(
      execFileSync(binary, ['--self-test-keyboard'], { encoding: 'utf8' }),
    ) as {
      result: {
        passed: boolean;
        bareCommandPassedThrough: boolean;
        standaloneFnSwallowed: boolean;
        globeFollowUpSwallowed: boolean;
        secondGlobePassesThrough: boolean;
        unswallowedFnGlobePassesThrough: boolean;
        extraKeyRejects: boolean;
        extraKeyOpaque: boolean;
        escapeVisible: boolean;
        returnReleaseAcrossObservationChanges: boolean;
        keypadEnterReleaseAcrossObservationChanges: boolean;
        staleOtherKeyPruned: boolean;
        heldOtherKeyStillVetoes: boolean;
        staleNamedKeyPruned: boolean;
        boundKeyNeverPruned: boolean;
        modifiersNeverPruned: boolean;
        releaseReportedAfterPrune: boolean;
      };
    };

    expect(payload.result).toMatchObject({
      passed: true,
      bareOptionPassedThrough: true,
      rightOptionTranslationMatches: true,
      rightOptionSpaceSwallowed: true,
      rightOptionTypingPassedThrough: true,
      leftOptionNotBound: true,
      // Inertial modifier key binding released (⌘C not swallowed), Fn still exclusive (shortcuts listening).
      bareCommandPassedThrough: true,
      standaloneFnSwallowed: true,
      // When Fn is swallowed, the 🌐 (179) is also swallowed; otherwise, the system still switches the input method. When Fn is not swallowed, the 🌐 is passed through (shortcuts monitoring).
      globeFollowUpSwallowed: true,
      secondGlobePassesThrough: true,
      unswallowedFnGlobePassesThrough: true,
      extraKeyRejects: true,
      extraKeyOpaque: true,
      escapeVisible: true,
      returnReleaseAcrossObservationChanges: true,
      keypadEnterReleaseAcrossObservationChanges: true,
      // Unbind the key that is held for more than 10 seconds before the next press; if it is held for less than 10 seconds, or if it is bound to another key or modifier key (shortcuts monitoring).
      staleOtherKeyPruned: true,
      heldOtherKeyStillVetoes: true,
      staleNamedKeyPruned: true,
      boundKeyNeverPruned: true,
      modifiersNeverPruned: true,
      releaseReportedAfterPrune: true,
    });
  });
});

it('macOS 原生观察快照不受全文长度限制，按选区截取且不切开代理对', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'pressay-field-swift-'));
  try {
    const main = path.join(temporary, 'main.swift');
    writeFileSync(
      main,
      `
import Foundation
let prefix = String(repeating: "前", count: 25000)
let suffix = String(repeating: "后", count: 25000)
let selected = String(repeating: "选", count: 5000)
precondition(FieldReader.localContent(prefix + selected + suffix, range: CFRange(location: 25000, length: 5000)) == String(repeating: "前", count: 5000) + selected + String(repeating: "后", count: 5000))
precondition(FieldReader.localContent(prefix + selected + "选" + suffix, range: CFRange(location: 25000, length: 5001)) == nil)
precondition(FieldReader.localContent(prefix + suffix, range: CFRange(location: 25000, length: 0)) == String(repeating: "前", count: 5000) + String(repeating: "后", count: 5000))
let emoji = "😀" + String(repeating: "字", count: 9998) + "😀"
precondition(FieldReader.localContent(emoji, range: CFRange(location: 5001, length: 0)) == String(repeating: "字", count: 9998))
`,
      { flush: true },
    );
    // The nanosecond timestamps of VirtioFS will change after writing; immutable source code is generated to save the files in full seconds, maintaining checks for changes in Swift input.
    const timestamp = Math.floor(Date.now() / 1000);
    utimesSync(main, timestamp, timestamp);
    const sources = path.join(appRoot, 'native/mac-helper/Sources');
    const executable = path.join(temporary, 'probe');
    execFileSync(
      'xcrun',
      [
        'swiftc',
        path.join(sources, 'FieldReader.swift'),
        path.join(sources, 'FocusContext.swift'),
        main,
        '-o',
        executable,
      ],
      { timeout: 60_000 },
    );
    execFileSync(executable, [], { timeout: 10_000 });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 90_000);
