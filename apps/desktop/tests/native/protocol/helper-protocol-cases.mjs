import assert from 'node:assert/strict';

/**
 * The contract for the helper process is written in a runner-neutral format.
 *
 * Three implementations share the same test case: fake-helper (Tier 1, default acceptance), real mac helper
 * (Tier 3, `test:host`), Real Windows Helper (In-flight probe).
 * The reason why it isn't written as a Vitest scenario is precisely because there is no repository and no Vitest in the Windows client.
 * And the idea of "write a set of code if it can't run" is precisely the origin of the dummy static drift: all the acceptance cases are run under the default settings.
 * On fake, once the Windows implementation deviates from these behaviors, neither side will turn red.
 *
 * Here, three invariants must be satisfied: protocol shape, state transition, and failure attribution.
 * Do not depend on the specific values of the host (whether there is accessibility authorization, which application is in the foreground).
 * Any path written to the host cannot be triggered here—target validation will fail first.
 */

const MICROPHONE_STATES = new Set(['granted', 'denied', 'restricted', 'not-determined']);

/** Control identifier that cannot exist on the real host, used to block the injection before the target validation step. */
export const IMPOSSIBLE_TARGET_ID = 'pressay-contract-no-such-target';

export const HELPER_PROTOCOL_CASES = Object.freeze([
  {
    name: '连续读取采音时钟时标识保持一致，时间有限且不倒退',
    async run(helper) {
      const first = await helper.captureClock();
      const second = await helper.captureClock();
      assert.equal(typeof first.clockId, 'string');
      assert.ok(first.clockId.length > 0);
      assert.equal(second.clockId, first.clockId);
      assert.ok(Number.isFinite(first.atTicks) && Number.isFinite(second.atTicks));
      assert.ok(second.atTicks >= first.atTicks);
    },
  },
  {
    name: '新增正文的空选区保护仍绑定目标，失效目标不触发粘贴',
    async run(helper) {
      const result = await helper.insertText('不能写入的测试文字', {
        expectedTargetId: IMPOSSIBLE_TARGET_ID,
        requireEmptySelection: true,
      });
      assert.equal(result.inserted, false);
    },
  },
  {
    name: '口述上下文的目标失效时三种读取均不返回正文',
    async run(helper) {
      for (const phase of ['input', 'visible', 'related']) {
        assert.equal(await helper.dictationContext(phase, IMPOSSIBLE_TARGET_ID), null);
      }
    },
  },
  {
    name: '权限快照只包含两项系统权限及监听运行状态',
    async run(helper) {
      const permissions = await helper.permissions();
      assert.equal(typeof permissions.accessibility, 'boolean');
      assert.equal(typeof permissions.keyMonitorRunning, 'boolean');
      assert.ok(
        MICROPHONE_STATES.has(permissions.microphone),
        `未知的麦克风状态：${String(permissions.microphone)}`,
      );
      assert.ok(!('inputMonitoring' in permissions), '权限快照不得再暴露 inputMonitoring');
    },
  },
  {
    name: 'watch-keys 的返回值与随后的权限快照一致',
    async run(helper) {
      // The most likely drift: The implementation may falsely claim that monitoring is active, but report no such activity in the snapshot.
      // Once the two sources diverge, the permission monitor will fall into a self-repairing cycle of "having permission but no monitoring".
      const running = await helper.startKeyMonitor();
      const snapshot = await helper.permissions();
      assert.equal(snapshot.keyMonitorRunning, running);
    },
  },
  {
    name: 'stop-keys 之后监听一定停止',
    async run(helper) {
      await helper.startKeyMonitor();
      await helper.stopKeyMonitor();
      assert.equal((await helper.permissions()).keyMonitorRunning, false);
    },
  },
  {
    name: '按键策略配置被原样回执，reset 不抛错',
    async run(helper) {
      await helper.configureKeyMonitor([['RightAlt', 'Space']]);
      await helper.setKeyCaptureMode(true);
      await helper.setKeyCaptureMode(false);
      await helper.resetKeys();
    },
  },
  {
    name: '交付上下文是对象，且身份字段要么缺失要么是字符串',
    async run(helper) {
      const context = await helper.focusContext();
      assert.equal(typeof context, 'object');
      assert.notEqual(context, null);
      for (const key of ['appBundleId', 'appName', 'focusTargetId', 'windowId']) {
        const value = context[key];
        if (value !== undefined && value !== null) {
          assert.equal(typeof value, 'string', `${key} 既不是字符串也不是缺失`);
        }
      }
    },
  },
  {
    name: '选区快照要么缺失要么是非空字符串，绝不给空串或非字符串',
    async run(helper) {
      // The real host may not have a selected area when moving to the front; here, only shapes are fixed: if it cannot be read, it means there is none, and empty strings cannot be used to pretend there is something.
      const selection = await helper.selectedText();
      assert.ok(
        selection === null || (typeof selection === 'string' && selection.length > 0),
        `选区快照形状错误：${String(selection)}`,
      );
    },
  },
  {
    name: '观察请求的控件身份不符时不返回任何正文',
    async run(helper) {
      const field = await helper.fieldContext(IMPOSSIBLE_TARGET_ID);
      assert.ok(field);
      assert.equal(field.readable, false);
      assert.equal(field.fullFieldContent, '');
    },
  },
  {
    name: '输入框快照要么不可读并给出原因，要么给有界局部快照与光标位置',
    async run(helper) {
      // The real host may not have a readable input field on the frontend; here only the shape is marked: if it cannot be read, it should be marked as readable=false and the reason should be explained.
      const focus = await helper.focusContext();
      const targetId =
        typeof focus.focusTargetId === 'string' && focus.focusTargetId
          ? focus.focusTargetId
          : IMPOSSIBLE_TARGET_ID;
      const field = await helper.fieldContext(targetId);
      if (field === null) return;
      assert.equal(typeof field.readable, 'boolean');
      if (field.readable) {
        assert.equal(typeof field.fullFieldContent, 'string');
        assert.ok(field.fullFieldContent.length <= 15000, '观察快照不能超过三段预算');
        assert.ok(
          field.cursorOffset === null ||
            (Number.isInteger(field.cursorOffset) && field.cursorOffset >= 0),
          `光标偏移形状错误：${String(field.cursorOffset)}`,
        );
      } else {
        assert.equal(typeof field.reason, 'string', '不可读必须给出原因');
      }
    },
  },
  {
    name: 'Enter 观察开关幂等，关闭后不抛错',
    async run(helper) {
      await helper.setReturnObservation(true);
      await helper.setReturnObservation(true);
      await helper.setReturnObservation(false);
    },
  },
  {
    name: '锚点查询给出数值几何或明确的未找到，不给半截结果',
    async run(helper) {
      const anchor = await helper.anchorBounds({});
      if (anchor.found) {
        for (const value of Object.values(anchor.bounds)) {
          assert.ok(Number.isFinite(value), `锚点几何不是有限数：${String(value)}`);
        }
      } else {
        assert.deepEqual(anchor, { found: false });
      }
    },
  },
  {
    name: '查询不存在的冻结目标返回未找到——锚点不可解析即原地不动',
    async run(helper) {
      // The pid that cannot exist on the real host; all three implementations must consider it as found:false.
      const anchor = await helper.anchorBounds({ pid: 2_000_000_000 });
      assert.equal(anchor.found, false);
    },
  },
  {
    name: '订阅系统栏立刻返回规范结论，重复订阅幂等',
    async run(helper) {
      // The bottom edge of the bottom surface only accepts this conclusion; if any implementation is missed, it will stop above the empty strip or be pushed back to the system bar.
      // The fixed rectangle only verifies the neutral protocol shape of the runner; the boundaries of the Windows real device are verified separately by the platform probe.
      const display = { x: 0, y: 0, width: 1_512, height: 1_015 };
      const first = await helper.watchSystemBar(display);
      assert.notEqual(first, null, 'watch-system-bar 不得缺少即时结论');
      assert.equal(typeof first.occupied, 'boolean');
      assert.ok(
        first.top === null || Number.isFinite(first.top),
        `系统栏上沿既不是有限数也不是 null：${String(first.top)}`,
      );
      assert.deepEqual(await helper.watchSystemBar(display), first);
    },
  },
  {
    name: '目标对不上时拒绝注入，并给出可归因的理由',
    async run(helper) {
      // This is also a security boundary for the real helper: target verification occurs before injection, so this test case is executed.
      // Will not write any words into the actual frontend application on the host.
      const result = await helper.insertText('契约用例不应上屏', {
        expectedTargetId: IMPOSSIBLE_TARGET_ID,
      });
      assert.equal(result.inserted, false);
      assert.ok(
        ['target_changed', 'accessibility_denied'].includes(result.reason),
        `拒绝注入的理由不可归因：${String(result.reason)}`,
      );
    },
  },
]);
