import { CLIENT_EVENT_SPEECH_CONNECT_FAILED_BODY_SCHEMA } from '@pressay/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  completed: true,
  valid: true,
  online: true,
  token: vi.fn(async (): Promise<string | null> => 'token'),
  send: vi.fn(
    async (_token: string, _body: { name: string; eventId: string }): Promise<{ ok: boolean }> => ({
      ok: true,
    }),
  ),
}));
vi.mock('electron', () => ({ net: { isOnline: () => mocks.online } }));
vi.mock('../../src/main/account/account-store.js', () => ({
  accountStore: { preferences: () => ({ onboardingCompleted: mocks.completed }) },
}));
vi.mock('../../src/main/account/auth-store.js', () => ({
  authStore: { accessToken: mocks.token },
}));
vi.mock('../../src/main/api/api-client.js', () => ({
  apiClient: { recordClientEvent: mocks.send },
}));
vi.mock('../../src/main/storage/local-data.js', () => ({
  ownerEpoch: { guard: () => ({ valid: () => mocks.valid }) },
}));
import {
  recordAppActivity,
  recordSpeechConnectFailed,
} from '../../src/main/telemetry/activity-events.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.completed = mocks.valid = mocks.online = true;
  mocks.token.mockResolvedValue('token');
  mocks.send.mockResolvedValue({ ok: true });
});
describe('活跃与首次正式使用', () => {
  it('[events.client-events-default-on] 正式开始默认上报活跃及首次使用候选，各有独立幂等键', async () => {
    await recordAppActivity('formal_run');

    expect(
      mocks.send.mock.calls.map((args: unknown[]) => (args[1] as { name: string }).name),
    ).toEqual(['app_active', 'first_run']);
    const bodies = mocks.send.mock.calls.map((args: unknown[]) => args[1] as { eventId: string });

    expect(bodies[0]?.eventId).not.toBe(bodies[1]?.eventId);
  });
  it.each(['practice_run', 'foreground'] as const)('%s 只上报活跃', async (source) => {
    await recordAppActivity(source);

    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      'token',
      expect.objectContaining({ name: 'app_active' }),
    );
  });
  it('未完成引导不产生首次使用', async () => {
    mocks.completed = false;
    await recordAppActivity('formal_run');

    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it('活动事件缺少登录会话时不发网络请求', async () => {
    mocks.token.mockResolvedValue(null);
    await recordAppActivity('formal_run');

    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('等待凭据期间切换账户，不发送旧活动', async () => {
    mocks.token.mockImplementationOnce(async () => {
      mocks.valid = false;
      return 'new-token';
    });
    await recordAppActivity('formal_run');

    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('上报或凭据读取失败不影响用户操作', async () => {
    mocks.send.mockRejectedValueOnce(new Error('offline'));

    await expect(recordAppActivity('foreground')).resolves.toBeUndefined();
    mocks.token.mockRejectedValueOnce(new Error('signed out'));

    await expect(recordAppActivity('foreground')).resolves.toBeUndefined();
  });
});

describe('实时连接失败', () => {
  const sentBody = (index = 0): Record<string, unknown> =>
    mocks.send.mock.calls[index]![1] as unknown as Record<string, unknown>;

  it.each([
    ['connect_timeout', 'timeout'],
    ['invalid_grant', 'authentication_failed'],
    ['unauthorized', 'authentication_failed'],
    ['rate_limited', 'service_unavailable'],
    ['unavailable', 'service_unavailable'],
    ['closed', 'service_unavailable'],
    ['queue_overflow', 'unknown'],
    [undefined, 'unknown'],
  ] as const)(
    '实时连接失败：错误码 %s 映射为 %s，事件体满足契约且不带 mode',
    async (code, reason) => {
      await recordSpeechConnectFailed('soniox', code);

      expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
        'token',
        expect.objectContaining({
          name: 'speech_connect_failed',
          speechProvider: 'soniox',
          reason,
        }),
      );
      expect(CLIENT_EVENT_SPEECH_CONNECT_FAILED_BODY_SCHEMA.safeParse(sentBody()).success).toBe(
        true,
      );
    },
  );

  it('失败当下设备离线即 network_unavailable，不看供应商错误码；在线状态不等凭据读取', async () => {
    mocks.online = false;
    mocks.token.mockImplementationOnce(async () => {
      mocks.online = true;
      return 'token';
    });
    await recordSpeechConnectFailed('soniox', 'invalid_grant');

    expect(sentBody()).toMatchObject({ reason: 'network_unavailable' });
  });

  it('每次连接尝试使用独立 eventId', async () => {
    await recordSpeechConnectFailed('soniox', 'unavailable');
    await recordSpeechConnectFailed('bailian', 'unavailable');

    expect(sentBody(0)['eventId']).not.toBe(sentBody(1)['eventId']);
  });

  it('未登录或等待凭据期间切换账户不出网', async () => {
    mocks.token.mockResolvedValueOnce(null);
    await recordSpeechConnectFailed('soniox', 'unavailable');
    mocks.token.mockImplementationOnce(async () => {
      mocks.valid = false;
      return 'new-token';
    });
    await recordSpeechConnectFailed('soniox', 'unavailable');

    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('发送失败或被旧服务端拒绝时静默丢弃，只发一次不重试', async () => {
    mocks.send.mockRejectedValueOnce(new Error('offline'));

    await expect(recordSpeechConnectFailed('soniox', 'unavailable')).resolves.toBeUndefined();
    mocks.send.mockResolvedValueOnce({ ok: false });

    await expect(recordSpeechConnectFailed('soniox', 'unavailable')).resolves.toBeUndefined();
    mocks.token.mockRejectedValueOnce(new Error('signed out'));

    await expect(recordSpeechConnectFailed('soniox', 'unavailable')).resolves.toBeUndefined();

    expect(mocks.send).toHaveBeenCalledTimes(2);
  });
});
