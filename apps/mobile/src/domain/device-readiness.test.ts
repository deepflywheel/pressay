import { expect, it } from 'vitest';

import { permissionRecoveryAction } from './device-readiness';

it('权限已授予时无需恢复操作', () => {
  expect(permissionRecoveryAction('granted')).toBe('none');
});

it('权限尚未询问过时请求系统授权', () => {
  expect(permissionRecoveryAction('not-determined')).toBe('request');
});

it('权限已拒绝时引导打开系统设置', () => {
  expect(permissionRecoveryAction('denied')).toBe('open-settings');
});
