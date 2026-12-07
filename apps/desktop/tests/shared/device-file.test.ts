import { DESKTOP_DEVICE_SETTINGS_SCHEMA } from '../../src/shared/device-settings.js';
import { describe, expect, it } from 'vitest';
import { readLocalContainer } from '@pressay/local-storage';
import { DESKTOP_DEVICE_FILE_SCHEMA } from '../../src/main/storage/device-file.js';

describe('桌面 device.json 兼容性', () => {
  it('保留已有字段并透传未知字段', () => {
    expect(Object.keys(DESKTOP_DEVICE_FILE_SCHEMA.shape).sort()).toEqual([
      'alwaysShowFloatingBar',
      'commandShortcut',
      'interactionSounds',
      'lastSeenProductUpdate',
      'lastSeenProductUpdateRevision',
      'launchAtLogin',
      'localeOverride',
      'microphoneDeviceId',
      'muteBackgroundAudio',
      'onboardingFlowVersion',
      'onboardingOwnerId',
      'onboardingStep',
      'quotaNoticeAcknowledgment',
      'showInDock',
      'translationShortcut',
      'voiceShortcut',
    ]);
    const future = { nested: true };

    expect(DESKTOP_DEVICE_FILE_SCHEMA.partial().parse({ __future: future })).toMatchObject({
      __future: future,
    });
  });

  it('对象文件按字段取默认，未知字段透传', () => {
    const read = readLocalContainer(
      '{"launchAtLogin":"nope","futureField":1,"localeOverride":"zh-CN"}',
      'object',
      DESKTOP_DEVICE_FILE_SCHEMA,
    );

    expect(read).toMatchObject({
      kind: 'ok',
      value: { launchAtLogin: true, localeOverride: 'zh-CN', futureField: 1 },
    });
  });

  it('旧文件默认开启口述静音，且保存的关闭状态通过桌面设置契约读取', () => {
    expect(DESKTOP_DEVICE_FILE_SCHEMA.parse({}).muteBackgroundAudio).toBe(true);
    const device = DESKTOP_DEVICE_FILE_SCHEMA.parse({ muteBackgroundAudio: false });
    expect(DESKTOP_DEVICE_SETTINGS_SCHEMA.parse(device).muteBackgroundAudio).toBe(false);
    expect(
      DESKTOP_DEVICE_SETTINGS_SCHEMA.partial().safeParse({ muteBackgroundAudio: 'off' }).success,
    ).toBe(false);
  });

  it('读取已保存的额度确认', () => {
    expect(
      DESKTOP_DEVICE_FILE_SCHEMA.parse({
        quotaNoticeAcknowledgment: {
          ownerId: 'owner-1',
          periodEndsAt: '2026-08-31T00:00:00.000Z',
          level: 'low',
        },
      }).quotaNoticeAcknowledgment,
    ).toEqual({
      ownerId: 'owner-1',
      periodEndsAt: '2026-08-31T00:00:00.000Z',
      level: 'low',
    });
  });
});
