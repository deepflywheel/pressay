import { describe, expect, it, vi } from 'vitest';

import {
  LOGIN_LAUNCH_ARG,
  loginItemSettings,
  wasLaunchedAtLogin,
} from '../../src/main/runtime/login-item.js';

/** Launch upon login: Launches automatically when the system logs in, without displaying the main window. Manually launching it will open it as usual. */
describe('登录时启动', () => {
  it('Windows 登录项带固定启动标记；macOS 只登记开关，不再传已失效的 openAsHidden', () => {
    expect(loginItemSettings('win32', true)).toEqual({
      openAtLogin: true,
      args: [LOGIN_LAUNCH_ARG],
    });
    expect(loginItemSettings('win32', false)).toEqual({
      openAtLogin: false,
      args: [LOGIN_LAUNCH_ARG],
    });
    expect(loginItemSettings('darwin', true)).toEqual({ openAtLogin: true });
  });

  it('Windows 只凭启动标记判定自启，不读 macOS 专有的 wasOpenedAtLogin', () => {
    const readLoginItem = vi.fn(() => ({ wasOpenedAtLogin: true }));

    expect(wasLaunchedAtLogin('win32', ['Pressay.exe', LOGIN_LAUNCH_ARG], readLoginItem)).toBe(
      true,
    );
    expect(wasLaunchedAtLogin('win32', ['Pressay.exe'], readLoginItem)).toBe(false);
    expect(readLoginItem).not.toHaveBeenCalled();
  });

  it('macOS 读登录项的 wasOpenedAtLogin；字段缺席按手动启动处理', () => {
    expect(wasLaunchedAtLogin('darwin', [], () => ({ wasOpenedAtLogin: true }))).toBe(true);
    expect(wasLaunchedAtLogin('darwin', [], () => ({ wasOpenedAtLogin: false }))).toBe(false);
    expect(wasLaunchedAtLogin('darwin', [LOGIN_LAUNCH_ARG], () => ({}))).toBe(false);
  });
});
