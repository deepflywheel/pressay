import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Seal of the credential file (auth desktop storage).
 *
 * macOS never touches `safeStorage`—touching it triggers the Keychain password field; Windows does not have file permission bits.
 * Sealed with DPAPI; no plaintext tokens appear in the file. The reading side recognizes both shapes, while the writing side only supports one type per platform.
 */
const encryptString = vi.fn((plain: string) => Buffer.from(`sealed:${plain}`, 'utf8'));
const decryptString = vi.fn((buffer: Buffer) => buffer.toString('utf8').replace(/^sealed:/u, ''));
let encryptionAvailable = true;

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => encryptionAvailable,
    encryptString,
    decryptString,
  },
}));

const { sealAuthPayload, openAuthPayload } = await import('../../src/main/account/auth-sealing.js');

const ORIGINAL_PLATFORM = process.platform;
const PAYLOAD = JSON.stringify({
  session: { accessToken: 'secret-token-value' },
  user: { id: 'u' },
});

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

afterEach(() => {
  setPlatform(ORIGINAL_PLATFORM);
  encryptionAvailable = true;
  vi.clearAllMocks();
});

describe('macOS', () => {
  it('明文进明文出，safeStorage 一次都不碰', () => {
    setPlatform('darwin');

    expect(sealAuthPayload(PAYLOAD)).toBe(PAYLOAD);
    expect(openAuthPayload(PAYLOAD)).toEqual(JSON.parse(PAYLOAD));
    expect(encryptString).not.toHaveBeenCalled();
    expect(decryptString).not.toHaveBeenCalled();
  });

  it('读到封印体时不去解：这台机器解不开别的 Windows 用户封的东西', () => {
    setPlatform('darwin');

    expect(openAuthPayload(JSON.stringify({ sealed: 'abc' }))).toBeNull();
    expect(decryptString).not.toHaveBeenCalled();
  });
});

describe('Windows', () => {
  it('落盘的是封印体，明文 token 不出现在文件里', () => {
    setPlatform('win32');
    const bytes = sealAuthPayload(PAYLOAD);

    expect(bytes).not.toBeNull();
    expect(bytes).not.toContain('secret-token-value');
    expect(JSON.parse(bytes ?? '')).toEqual({ sealed: expect.any(String) });
  });

  it('Windows 凭据经 safeStorage 封存后可解封，读回原始凭据数据', () => {
    setPlatform('win32');
    const bytes = sealAuthPayload(PAYLOAD) ?? '';

    expect(openAuthPayload(bytes)).toEqual(JSON.parse(PAYLOAD));
  });

  it('明文文件照样能读：形状是自描述的，fixture 与调试写明文也能登录', () => {
    setPlatform('win32');

    expect(openAuthPayload(PAYLOAD)).toEqual(JSON.parse(PAYLOAD));
    expect(decryptString).not.toHaveBeenCalled();
  });

  it('DPAPI 不可用时不落盘，而不是退回明文', () => {
    setPlatform('win32');
    encryptionAvailable = false;

    expect(sealAuthPayload(PAYLOAD)).toBeNull();
    expect(encryptString).not.toHaveBeenCalled();
  });
});
