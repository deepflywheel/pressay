import { describe, expect, it } from 'vitest';

import { detectBrowserPlatform, type BrowserPlatformInput } from '../../src/lib/browser-platform';

describe('浏览器系统识别纯函数', () => {
  it.each<{ name: string; input?: BrowserPlatformInput | null; expected: string }>([
    { name: '未传输入', expected: 'unknown' },
    { name: 'null 输入', input: null, expected: 'unknown' },
    { name: '空对象', input: {}, expected: 'unknown' },
    {
      name: '空字段',
      input: { userAgent: '', platform: '', userAgentData: { platform: '' } },
      expected: 'unknown',
    },
    {
      name: 'null 字段',
      input: { userAgent: null, platform: null, maxTouchPoints: null, userAgentData: null },
      expected: 'unknown',
    },
    {
      name: 'null Client Hints 平台',
      input: { userAgentData: { platform: null } },
      expected: 'unknown',
    },
    {
      name: '荣耀 Android UA',
      input: {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; HONOR PGT-AN10) Mobile Safari/537.36',
        platform: 'Linux armv8l',
      },
      expected: 'android',
    },
    {
      name: 'Android 微信 UA',
      input: {
        userAgent:
          'Mozilla/5.0 (Linux; Android 12; ANY-AN00 Build/HONORANY-AN00) Mobile MicroMessenger/8.0.49',
      },
      expected: 'android',
    },
    {
      name: 'Android Client Hints',
      input: { platform: 'Linux x86_64', userAgentData: { platform: 'Android', mobile: true } },
      expected: 'android',
    },
    { name: 'Android 旧平台字段', input: { platform: 'Android' }, expected: 'android' },
    {
      name: '移动端 UA 优先于 Windows',
      input: { userAgent: 'Android 14', platform: 'Win32', userAgentData: { platform: 'Windows' } },
      expected: 'android',
    },
    {
      name: 'iPhone UA 不误判 Mac',
      input: { userAgent: 'iPhone; CPU iPhone OS 18_0 like Mac OS X', platform: 'MacIntel' },
      expected: 'ios',
    },
    { name: 'iPad UA', input: { userAgent: 'iPad; CPU OS 18_0 like Mac OS X' }, expected: 'ios' },
    {
      name: 'iOS Client Hints 标准平台名',
      input: { userAgentData: { platform: 'iOS', mobile: true } },
      expected: 'ios',
    },
    {
      name: 'Chrome OS 不推荐 Android',
      input: { userAgentData: { platform: 'Chrome OS' } },
      expected: 'unknown',
    },
    {
      name: 'Fuchsia 不推荐 Android',
      input: { userAgentData: { platform: 'Fuchsia' } },
      expected: 'unknown',
    },
    { name: 'iPod 平台', input: { platform: 'iPod' }, expected: 'ios' },
    {
      name: 'iPad 桌面模式',
      input: {
        platform: 'MacIntel',
        maxTouchPoints: 5,
        userAgent: 'Macintosh; Intel Mac OS X 10_15',
      },
      expected: 'ios',
    },
    { name: 'Mac 无触控信号', input: { platform: 'MacIntel' }, expected: 'macos' },
    {
      name: 'Mac null 触控信号',
      input: { platform: 'MacIntel', maxTouchPoints: null },
      expected: 'macos',
    },
    { name: 'Mac 零触控', input: { platform: 'MacIntel', maxTouchPoints: 0 }, expected: 'macos' },
    {
      name: '未知移动设备不推荐桌面',
      input: { platform: 'Win32', userAgentData: { mobile: true } },
      expected: 'unknown',
    },
    {
      name: 'mobile false 不覆盖 Android',
      input: { userAgent: 'Android', userAgentData: { mobile: false } },
      expected: 'android',
    },
    {
      name: 'Windows UA',
      input: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      expected: 'windows',
    },
    { name: 'Windows 旧平台', input: { platform: 'Win32' }, expected: 'windows' },
    {
      name: 'Windows Client Hints 优先',
      input: { platform: 'MacIntel', userAgentData: { platform: 'Windows' } },
      expected: 'windows',
    },
    {
      name: '空 Client Hints 回退旧平台',
      input: { platform: 'Win32', userAgentData: { platform: '' } },
      expected: 'windows',
    },
    {
      name: 'macOS Client Hints',
      input: { userAgentData: { platform: 'macOS' } },
      expected: 'macos',
    },
    {
      name: 'Mac UA',
      input: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
      expected: 'macos',
    },
    {
      name: 'Linux 不回退到旧 Mac 标识',
      input: { platform: 'MacIntel', userAgentData: { platform: 'Linux' } },
      expected: 'unknown',
    },
    {
      name: 'Linux',
      input: { platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' },
      expected: 'unknown',
    },
    { name: '未知系统', input: { platform: 'OtherOS' }, expected: 'unknown' },
    {
      name: 'macOS Client Hints 不被 Windows UA 覆盖',
      input: {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        userAgentData: { platform: 'macOS' },
      },
      expected: 'macos',
    },
    {
      name: 'Linux Client Hints 不被 Mac UA 覆盖',
      input: {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        userAgentData: { platform: 'Linux' },
      },
      expected: 'unknown',
    },
    {
      name: 'iPad 桌面 UA 缺失旧平台字段',
      input: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 },
      expected: 'ios',
    },
    {
      name: '触屏 Windows 仍为 Windows',
      input: { platform: 'Win32', maxTouchPoints: 10 },
      expected: 'windows',
    },
    {
      name: 'Android 桌面模式保留 Client Hints',
      input: {
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
        platform: 'Linux x86_64',
        userAgentData: { platform: 'Android', mobile: false },
      },
      expected: 'android',
    },
    {
      name: 'Android 桌面模式隐藏全部 Android 信号',
      input: {
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
        platform: 'Linux x86_64',
        maxTouchPoints: 5,
        userAgentData: { platform: 'Linux', mobile: false },
      },
      expected: 'unknown',
    },
    { name: '大小写兼容', input: { userAgentData: { platform: 'aNdRoId' } }, expected: 'android' },
    {
      name: 'HarmonyOS 5 及以上（ArkWeb，不带 Android）',
      input: {
        userAgent:
          'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 ArkWeb/4.1.6.1 Mobile HuaweiBrowser/5.0.4.300',
      },
      expected: 'harmonyos',
    },
    {
      name: 'HarmonyOS Client Hints 平台名',
      input: { userAgentData: { platform: 'HarmonyOS', mobile: true } },
      expected: 'harmonyos',
    },
    {
      name: 'HarmonyOS 4 及更早仍按 Android（可装 APK）',
      input: {
        userAgent:
          'Mozilla/5.0 (Linux; Android 12; HarmonyOS; NOH-AN00; HMSCore 6.13.0.302) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.5735.196 HuaweiBrowser/15.0.4.312 Mobile Safari/537.36',
      },
      expected: 'android',
    },
  ])('浏览器信号为 $name 时识别为 $expected', ({ input, expected }) => {
    expect(detectBrowserPlatform(input)).toBe(expected);
  });

  it('不修改输入，相同输入重复调用结果一致', () => {
    const hints = Object.freeze({ platform: 'Android', mobile: true });
    const input = Object.freeze({ platform: 'Linux armv8l', userAgentData: hints });

    expect(detectBrowserPlatform(input)).toBe('android');
    expect(detectBrowserPlatform(input)).toBe('android');
    expect(input).toEqual({
      platform: 'Linux armv8l',
      userAgentData: { platform: 'Android', mobile: true },
    });
  });
});
