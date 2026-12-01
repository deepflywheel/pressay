import { describe, expect, it } from 'vitest';

import {
  ALERT_ACTION_SCHEMA,
  ALERT_IDS,
  ALERT_SPECS,
  FLOATING_BAR_ALERT_SCHEMA,
  alertSpec,
} from '../../src/shared/alerts.js';

const minimalAlert = {
  instanceId: 'alert-1',
  id: ALERT_IDS.failed,
  title: { key: 'error.request' },
};

describe('FLOATING_BAR_ALERT_SCHEMA', () => {
  it('最小形态只传实例、id 与文案 key，actions 默认为空', () => {
    expect(FLOATING_BAR_ALERT_SCHEMA.parse(minimalAlert)).toEqual({
      ...minimalAlert,
      actions: [],
    });
  });

  it('自然语言和渲染属性不能穿过 IPC', () => {
    expect(
      FLOATING_BAR_ALERT_SCHEMA.safeParse({
        ...minimalAlert,
        title: '请求失败',
      }).success,
    ).toBe(false);
    expect(
      FLOATING_BAR_ALERT_SCHEMA.safeParse({
        ...minimalAlert,
        title: { key: '请求失败' },
      }).success,
    ).toBe(false);
    expect(
      FLOATING_BAR_ALERT_SCHEMA.safeParse({
        ...minimalAlert,
        level: 'danger',
        scope: 'run',
      }).success,
    ).toBe(false);
    expect(
      FLOATING_BAR_ALERT_SCHEMA.safeParse({
        ...minimalAlert,
        actions: [{ label: '打开设置', action: 'open-settings' }],
      }).success,
    ).toBe(false);
  });

  it('用户内容正文是参数不是文案：非空字符串可穿过 IPC，空串被拒', () => {
    expect(FLOATING_BAR_ALERT_SCHEMA.parse({ ...minimalAlert, body: '改写后的结果' }).body).toBe(
      '改写后的结果',
    );
    expect(FLOATING_BAR_ALERT_SCHEMA.safeParse({ ...minimalAlert, body: '' }).success).toBe(false);
  });

  it('日期和列表以语言中立结构传递', () => {
    const result = FLOATING_BAR_ALERT_SCHEMA.parse({
      ...minimalAlert,
      description: {
        key: 'alert.quota_resets_at',
        values: { time: { kind: 'date-time', value: '2026-08-25T00:00:00.000Z' } },
      },
      actions: [{ labelKey: 'action.open_account', action: 'open-account' }],
    });

    expect(result.description?.values?.time).toEqual({
      kind: 'date-time',
      value: '2026-08-25T00:00:00.000Z',
    });
  });

  it('快捷键以键位结构传递：键名须在受支持键集合内，且不能为空', () => {
    const shortcut = (keys: unknown) =>
      FLOATING_BAR_ALERT_SCHEMA.safeParse({
        ...minimalAlert,
        title: { key: 'alert.idle_shortcut', values: { shortcut: { kind: 'shortcut', keys } } },
      });

    expect(shortcut(['LeftCommand', 'Space']).success).toBe(true);
    expect(shortcut(['右 Alt']).success).toBe(false);
    expect(shortcut([]).success).toBe(false);
  });

  it('气泡至多一个主动作，并拒绝已删除的 retry', () => {
    expect(
      FLOATING_BAR_ALERT_SCHEMA.safeParse({
        ...minimalAlert,
        actions: [
          { labelKey: 'action.open_settings', action: 'open-settings' },
          { labelKey: 'action.open_account', action: 'open-account' },
        ],
      }).success,
    ).toBe(false);
    expect(
      FLOATING_BAR_ALERT_SCHEMA.safeParse({
        ...minimalAlert,
        actions: [{ labelKey: 'action.say_again', action: 'retry' }],
      }).success,
    ).toBe(false);
  });
});

describe('提示登记表门禁', () => {
  it('id 互不重复，且每个 id 恰好有一份 spec', () => {
    const ids = Object.values(ALERT_IDS);

    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(ALERT_SPECS).sort()).toEqual([...ids].sort());
    for (const id of ids) expect(alertSpec(id)).toBe(ALERT_SPECS[id]);
  });

  it('动作枚举互不重复且不含无接收方动作', () => {
    const actions = ALERT_ACTION_SCHEMA.options;

    expect(new Set(actions).size).toBe(actions.length);
    expect(actions).not.toContain('retry');
  });

  it('明示按停无内容没有回执：登记表里不存在这条提示', () => {
    expect(Object.values(ALERT_IDS)).not.toContain('run.no-speech');
  });
});
