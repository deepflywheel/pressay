import { expect, it } from 'vitest';

import type { NativeHelper } from '../../../src/main/system/native-helper.js';
import { HELPER_PROTOCOL_CASES } from './helper-protocol-cases.mjs';

/**
 * Contract for the boundaries of the helper process.
 *
 * The invariants of the protocol are written in a `helper-protocol-cases.mjs` that is neutral to the runner.
 * By fake-helper (Tier 1, default acceptance), real mac helper (Tier 3, `test:host`)
 * Run with the same version as the real Windows helper (in-flight probe); without this common constraint, the proxy will follow
 * Product evolution leads to silent drift, where hierarchical testing becomes a waste of time in exchange for speed—this is the most typical way of dying in hierarchical testing.
 * See the verification rules.
 *
 * This document also includes additional sections dedicated to the TS client: process lifecycle and event-driven status.
 * They are verifying the implementation of NativeHelper, so there is no need and it cannot be rerun within the client machine.
 */

export function helperContractCases(createHelper: () => NativeHelper): void {
  async function withHelper(body: (helper: NativeHelper) => Promise<void>): Promise<void> {
    const helper = createHelper();
    try {
      await helper.start();
      await body(helper);
    } finally {
      helper.stop();
    }
  }

  for (const protocolCase of HELPER_PROTOCOL_CASES) {
    it(protocolCase.name, async () => {
      await withHelper(async (helper) => {
        await protocolCase.run(helper);
      });
    });
  }

  it('spawn 不等于可用：hello 之前不算就绪', async () => {
    const helper = createHelper();
    try {
      expect(helper.isRunning).toBe(false);
      await helper.start();
      expect(helper.isRunning).toBe(true);
    } finally {
      helper.stop();
    }
  });

  it('宿主输入焦点快照始终是布尔值', async () => {
    await withHelper(async (helper) => {
      expect(typeof helper.hostInputFocused).toBe('boolean');
    });
  });

  it('暂停释放进程之后仍可重新启动', async () => {
    await withHelper(async (helper) => {
      helper.suspend();
      expect(helper.isRunning).toBe(false);
      await helper.start();
      expect(helper.isRunning).toBe(true);
    });
  });
}
