import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkForMobileUpdate } from './check-for-mobile-update';

const probes = vi.hoisted(() => ({
  check: vi.fn(),
  openUrl: vi.fn(),
  showAlert: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock('../services/api-client', () => ({ mobilePolicy: { check: probes.check } }));
vi.mock('../native/mobile-runtime', () => ({ mobileRuntime: { openUrl: probes.openUrl } }));
vi.mock('./AlertDialog', () => ({ showAlert: probes.showAlert }));
vi.mock('./Toast', () => ({ showToast: probes.showToast }));

describe('手动检查更新', () => {
  beforeEach(() => vi.resetAllMocks());

  it('网络中断显示重试对话框，重试成功后在原页提示已是最新版本', async () => {
    probes.check
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ status: 'supported' });
    await checkForMobileUpdate('zh-CN');
    expect(probes.showToast).not.toHaveBeenCalled();
    const [title, message, actions] = probes.showAlert.mock.calls[0]!;
    expect(title).toBe('无法检查更新');
    expect(message).toBe('请检查网络连接，稍后再试。');
    expect(actions[0].text).toBe('重试');
    expect(actions[1]).toEqual({ text: '取消', style: 'cancel' });
    actions[0].onPress();
    await Promise.resolve();
    expect(probes.check.mock.calls).toEqual([['manual'], ['manual']]);
    expect(probes.showToast).toHaveBeenCalledWith('mobile.update.latest');
    expect(probes.openUrl).not.toHaveBeenCalled();
  });

  it('没有策略时保持当前状态，获得新版后打开返回的渠道链接', async () => {
    const downloadUrl = 'https://pressay.ai/en/download/';
    probes.check
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: 'deprecated', downloadUrl });
    await checkForMobileUpdate('en-US');
    expect(probes.showAlert.mock.calls[0]![0]).toBe('Couldn’t check for updates');
    expect(probes.openUrl).not.toHaveBeenCalled();
    await checkForMobileUpdate('en-US');
    expect(probes.openUrl).toHaveBeenCalledWith(downloadUrl);
    expect(probes.showToast).not.toHaveBeenCalled();
  });
});
