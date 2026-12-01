import { describe, expect, it } from 'vitest';

import {
  MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA,
  MOBILE_QUOTA_NOTICE_COMMAND_SCHEMA,
} from './quota-notice-command';

const valid = {
  action: 'ack-quota-notice',
  commandId: '550e8400-e29b-41d4-a716-446655440000',
  ownerId: 'owner-1',
  periodEndsAt: '2026-08-31T00:00:00.000Z',
  level: 'low',
  hostSessionGeneration: 3,
  shownAt: '2026-08-25T12:00:00.000Z',
} as const;

describe('mobile quota notice acknowledgment command', () => {
  it('quota-notice-ack.json 字段保持兼容', () => {
    expect(Object.keys(MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA.shape).sort()).toEqual([
      'action',
      'commandId',
      'hostSessionGeneration',
      'level',
      'ownerId',
      'periodEndsAt',
      'shownAt',
    ]);
  });

  it('接受完整输入的命令', () => {
    expect(MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA.parse(valid)).toEqual(valid);
  });

  it('拒绝跨主机或歧义命令', () => {
    expect(
      MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA.safeParse({ ...valid, hostSessionGeneration: -1 })
        .success,
    ).toBe(false);
    expect(
      MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA.safeParse({ ...valid, level: 'none' }).success,
    ).toBe(false);
    expect(
      MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA.safeParse({ ...valid, extra: true }).success,
    ).toBe(false);
  });
});

describe('mobile quota notice presentation command', () => {
  it('quota-notice.json 字段保持兼容', () => {
    expect(Object.keys(MOBILE_QUOTA_NOTICE_COMMAND_SCHEMA.shape).sort()).toEqual([
      'action',
      'commandId',
      'createdAt',
      'hostSessionGeneration',
      'level',
      'ownerId',
      'periodEndsAt',
      'remaining',
      'requestId',
    ]);
  });

  const presentation = {
    action: 'present-quota-notice',
    commandId: '550e8400-e29b-41d4-a716-446655440001',
    requestId: 'request-1',
    ownerId: 'owner-1',
    periodEndsAt: '2026-08-31T00:00:00.000Z',
    level: 'exhausted',
    hostSessionGeneration: 4,
    createdAt: '2026-08-25T12:00:01.000Z',
  } as const;

  it('绑定通知至某一所有者，请求并可见主机生成', () => {
    expect(MOBILE_QUOTA_NOTICE_COMMAND_SCHEMA.parse(presentation)).toEqual(presentation);
    expect(
      MOBILE_QUOTA_NOTICE_COMMAND_SCHEMA.safeParse({ ...presentation, hostSessionGeneration: -1 })
        .success,
    ).toBe(false);
    expect(
      MOBILE_QUOTA_NOTICE_COMMAND_SCHEMA.safeParse({ ...presentation, requestId: '' }).success,
    ).toBe(false);
    expect(
      MOBILE_QUOTA_NOTICE_COMMAND_SCHEMA.safeParse({ ...presentation, level: 'none' }).success,
    ).toBe(false);
  });
});
