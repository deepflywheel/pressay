import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { helperContractCases } from './protocol/helper-contract-cases.js';
import { protocolSubject, waitForProbeTarget } from './protocol/windows-helper-protocol.mjs';

/**
 * Tier 1: Helper contract for the stand-in side.
 *
 * True process, true JSONL, true handshake, but only using resources derived from this process, allowing it to run parallel to humans.
 * The same set of test cases on the real implementation side are in `tests/host/macos/helper-contract.host.test.ts`.
 */
vi.mock('electron', () => ({ app: { getAppPath: () => appRoot } }));

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fakeHelperScript = path.join(appRoot, 'native', 'fake-helper', 'main.mjs');

const { NativeHelper } = await import('../../src/main/system/native-helper.js');

describe('helper 契约 · fake-helper', () => {
  helperContractCases(
    () =>
      new NativeHelper({
        command: process.execPath,
        args: [fakeHelperScript],
        entry: fakeHelperScript,
      }),
  );
});

describe('三个 helper 实现共跑同一份协议契约', () => {
  // There is no repository or Vitest inside the aircraft, so Windows side once wrote its own set of assertions.
  // Once the two branches diverge, the default acceptance test will be run on the fake environment. There will be no drift in the Windows implementation on either side.
  const read = (relativePath: string): string =>
    readFileSync(new URL(relativePath, import.meta.url), 'utf8');

  it('Windows 客机探针执行共享用例，而不是自写一套', () => {
    const probe = read('../../scripts/verification/windows-helper-probe.mjs');

    expect(probe).toContain("from '../../tests/native/protocol/helper-protocol-cases.mjs'");
    expect(probe).toContain('runProtocolContract(request, architecture)');
  });

  it('共享用例随探针进入客机——漏了这一步客机内会直接 import 失败', () => {
    expect(read('../../scripts/verification/run-windows-helper-probe.mjs')).toContain(
      'tests/native/protocol/helper-protocol-cases.mjs',
    );
    expect(read('../../scripts/verification/run-windows-helper-probe.mjs')).toContain(
      'tests/native/protocol/windows-helper-protocol.mjs',
    );
  });
});

describe('Windows 探针协议适配', () => {
  it.each([
    ['选中文字', '选中文字'],
    ['', null],
    [undefined, null],
    [42, null],
  ])('选区返回值 %j 归一化为 %j', async (value, expected) => {
    const request = vi.fn().mockResolvedValue({ selectedText: value });

    expect(await protocolSubject(request).selectedText()).toBe(expected);
    expect(request).toHaveBeenCalledWith('selection');
  });

  it('输入框读取保留正文，非法光标位置归一化为空', async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ readable: true, fullFieldContent: '输入框正文', cursorOffset: -1 });

    expect(await protocolSubject(request).fieldContext('fake-target-field')).toMatchObject({
      readable: true,
      reason: null,
      fullFieldContent: '输入框正文',
      cursorOffset: null,
    });
    expect(request).toHaveBeenCalledWith('field-context', {
      expectedTargetId: 'fake-target-field',
    });
  });

  it('不可读输入框保留原因，观察开关确实送往 helper', async () => {
    const request = vi.fn().mockResolvedValue({ readable: false, reason: 'secure_field' });
    const subject = protocolSubject(request);

    expect(await subject.fieldContext('fake-target-field')).toMatchObject({
      readable: false,
      reason: 'secure_field',
    });
    await subject.setReturnObservation(true);
    await subject.setReturnObservation(false);

    expect(request.mock.calls.slice(-2)).toEqual([
      ['set-return-observation', { enabled: true }],
      ['set-return-observation', { enabled: false }],
    ]);
  });
});

describe('有界观察快照 · helper 协议', () => {
  it('粘贴成功返回 A 框身份；同应用切到含相同成稿的 B 框后，helper 拒绝返回正文', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pressay-field-target-'));
    const scenario = path.join(directory, 'scenario.json');
    const helper = new NativeHelper({
      command: process.execPath,
      args: [fakeHelperScript],
      entry: fakeHelperScript,
      env: { ...process.env, PRESSAY_FAKE_HELPER_SCENARIO: scenario },
    });
    try {
      writeFileSync(scenario, JSON.stringify({ context: { focusTargetId: 'field-a' } }));
      await helper.start();
      const inserted = await helper.insertText('测试成稿', { captureObservationTarget: true });

      expect(inserted).toMatchObject({ inserted: true, observationTargetId: 'field-a' });
      expect(await helper.fieldContext('field-a')).toMatchObject({
        readable: true,
        fullFieldContent: '测试成稿',
      });

      writeFileSync(
        scenario,
        JSON.stringify({
          context: { focusTargetId: 'field-b' },
          field: { fullFieldContent: 'B 框的独立标记与测试成稿' },
        }),
      );

      expect(await helper.fieldContext('field-a')).toMatchObject({
        readable: false,
        reason: 'target_changed',
        fullFieldContent: '',
      });
    } finally {
      helper.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('长正文读取最近上下文，保留完整选区；选区超限拒绝采样', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pressay-field-'));
    const scenario = path.join(directory, 'scenario.json');
    const helper = new NativeHelper({
      command: process.execPath,
      args: [fakeHelperScript],
      entry: fakeHelperScript,
      env: { ...process.env, PRESSAY_FAKE_HELPER_SCENARIO: scenario },
    });
    const update = (selected: string) =>
      writeFileSync(
        scenario,
        JSON.stringify({
          field: {
            readable: true,
            fullFieldContent: '前'.repeat(25000) + selected + '后'.repeat(25000),
            cursorOffset: 25000 + selected.length,
            selectedLength: selected.length,
          },
        }),
      );
    try {
      update('选'.repeat(5000));
      await helper.start();

      expect(await helper.fieldContext('fake-target-field')).toMatchObject({
        readable: true,
        fullFieldContent: '前'.repeat(5000) + '选'.repeat(5000) + '后'.repeat(5000),
        cursorOffset: 10000,
      });
      update('选'.repeat(5001));

      expect(await helper.fieldContext('fake-target-field')).toMatchObject({
        readable: false,
        reason: 'selection_too_long',
      });
      update('');

      expect(await helper.fieldContext('fake-target-field')).toMatchObject({
        readable: true,
        fullFieldContent: '前'.repeat(5000) + '后'.repeat(5000),
        cursorOffset: 5000,
      });
    } finally {
      helper.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('Windows 注入探针目标启动', () => {
  function target(script: string) {
    const root = mkdtempSync(path.join(tmpdir(), 'pressay-probe-target-'));
    const ready = path.join(root, 'ready');
    const child = spawn(process.execPath, ['-e', script, ready], {
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    const closed = once(child, 'close');
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
      rmSync(root, { recursive: true, force: true });
    });
    return { child, ready, closed };
  }

  it('真实子进程退出而未就绪时立即报告退出码，不再等到就绪超时', async () => {
    const { child, ready, closed } = target('process.exit(3)');
    await closed;

    await expect(waitForProbeTarget(child, ready, '注入目标就绪')).rejects.toThrow(
      '目标进程退出：exit=3',
    );
  });

  it('真实子进程完成就绪握手后才允许继续注入', async () => {
    const { child, ready } = target(
      "require('node:fs').writeFileSync(process.argv[1], 'ready');process.stdin.resume();",
    );

    await expect(waitForProbeTarget(child, ready, '注入目标就绪')).resolves.toBeUndefined();
    expect(child.exitCode).toBeNull();
  });
});
