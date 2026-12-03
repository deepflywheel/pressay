import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const source = vi.hoisted(() => ({
  scriptURL: 'http://192.168.50.28:8081/index.bundle?platform=ios',
  os: 'ios',
  bundledDevelopment: false,
}));
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return source.os;
    },
  },
  NativeModules: {
    PressayMobileRuntime: {
      getConstants: () => ({ bundledDevelopment: source.bundledDevelopment }),
    },
  },
  NativeEventEmitter: class {},
  TurboModuleRegistry: {
    get: (name: string) => (name === 'SourceCode' ? { getConstants: () => source } : null),
  },
}));

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  source.os = 'ios';
  source.bundledDevelopment = false;
});

// Compile the real dependency graph once during suite setup. Each case still
// resets module state and verifies initialization with its own runtime inputs.
beforeAll(async () => {
  vi.stubGlobal('__DEV__', true);
  await import('./api-client');
});

describe('Dev 真机 API 环境', () => {
  it('Play 开发包无 Metro、JS 非调试模式时，API 与登录仍只连接开发回环', async () => {
    vi.resetModules();
    vi.stubGlobal('__DEV__', false);
    source.os = 'android';
    source.bundledDevelopment = true;
    source.scriptURL = 'assets://index.android.bundle';
    const { API_BASE_URL } = await import('./api-client');
    const { APP_LOGIN_SCHEME, websiteLoginUrl } = await import('./browser-login');
    const { mobileRuntime } = await import('../native/mobile-runtime');

    expect(API_BASE_URL).toBe('http://127.0.0.1:10040');
    expect(APP_LOGIN_SCHEME).toBe('pressay-dev');
    expect(websiteLoginUrl('en-US', 'email', 'flow', 'challenge')).toBe(
      'http://127.0.0.1:10041/en/desktop-login/#flow=flow&challenge=challenge&method=email',
    );
    expect(mobileRuntime.developmentBuild).toBe(true);
  });

  it('鸿蒙 debug 包内置的键盘 bundle 连接开发回环，与主程序同一后端', async () => {
    vi.resetModules();
    vi.stubGlobal('__DEV__', false);
    source.os = 'harmony';
    source.bundledDevelopment = true;
    source.scriptURL = 'resource://RAWFILE/keyboard.harmony.js';
    const { API_BASE_URL } = await import('./api-client');

    expect(API_BASE_URL).toBe('http://127.0.0.1:10040');
  });

  it('鸿蒙 release 包内置 bundle 连接正式环境', async () => {
    vi.resetModules();
    vi.stubGlobal('__DEV__', false);
    source.os = 'harmony';
    source.scriptURL = 'resource://RAWFILE/keyboard.harmony.js';
    const { API_BASE_URL } = await import('./api-client');

    expect(API_BASE_URL).toBe('https://api.pressay.ai');
  });

  it('Android 正式内置 bundle 不因设备具有开发端口而进入开发环境', async () => {
    vi.resetModules();
    vi.stubGlobal('__DEV__', false);
    source.os = 'android';
    source.scriptURL = 'assets://index.android.bundle';
    const { API_BASE_URL } = await import('./api-client');
    const { APP_LOGIN_SCHEME, websiteLoginUrl } = await import('./browser-login');

    expect(API_BASE_URL).toBe('https://api.pressay.ai');
    expect(APP_LOGIN_SCHEME).toBe('pressay');
    expect(websiteLoginUrl('en-US', 'email', 'flow', 'challenge')).toMatch(
      /^https:\/\/pressay\.ai\//,
    );
  });
  it.each([
    ['http://192.168.50.28:8081/index.bundle?platform=ios', 'http://192.168.50.28:10040'],
    ['http://127.0.0.1:8081/index.bundle', 'http://127.0.0.1:10040'],
    ['http://[::1]:8081/index.bundle', 'http://[::1]:10040'],
    ['http://localhost:8081/index.bundle?platform=android', 'http://localhost:10040'],
    ['http://10.0.2.2:8081/index.bundle?platform=android', 'http://10.0.2.2:10040'],
  ])('开发请求连接 bundle 所在宿主：%s', async (scriptURL, expected) => {
    vi.resetModules();
    vi.stubGlobal('__DEV__', true);
    source.scriptURL = scriptURL;
    const { API_BASE_URL } = await import('./api-client');

    expect(API_BASE_URL).toBe(expected);
  });

  it.each([
    ['http://192.168.50.28:8081/index.bundle?platform=ios', 'http://192.168.50.28:10041'],
    ['http://127.0.0.1:8081/index.bundle', 'http://127.0.0.1:10041'],
    ['http://[::1]:8081/index.bundle', 'http://127.0.0.1:10041'],
    ['http://localhost:8081/index.bundle?platform=android', 'http://127.0.0.1:10041'],
    ['http://10.0.2.2:8081/index.bundle?platform=android', 'http://10.0.2.2:10041'],
  ])('开发站与 API 同在 bundle 所在宿主，回环一律取 127.0.0.1：%s', async (scriptURL, expected) => {
    vi.resetModules();
    source.scriptURL = scriptURL;
    const { mobileRuntime } = await import('../native/mobile-runtime');

    expect(mobileRuntime.developmentWebsiteOrigin()).toBe(expected);
  });

  it('Dev 缺少开发机地址时失败，不能静默连生产', async () => {
    vi.resetModules();
    vi.stubGlobal('__DEV__', true);
    source.scriptURL = 'file:///app/main.jsbundle';

    await expect(import('./api-client')).rejects.toThrow('development_bundle_url_unavailable');
  });

  it('Release 不受开发机地址影响', async () => {
    vi.resetModules();
    vi.stubGlobal('__DEV__', false);
    source.scriptURL = 'http://192.168.50.28:8081/index.bundle';
    const { API_BASE_URL } = await import('./api-client');

    expect(API_BASE_URL).toBe('https://api.pressay.ai');
  });
});
