import { expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({ manageAppleSubscriptions: vi.fn() }));
vi.mock('react-native', () => ({
  NativeModules: { PressayMobileRuntime: native },
  Platform: { OS: 'ios', Version: 26 },
  NativeEventEmitter: class {},
  TurboModuleRegistry: { get: () => null },
  Linking: {},
  PermissionsAndroid: {},
}));
import { mobileRuntime } from './mobile-runtime';
it('订阅管理仅在原生关闭承诺完成时完成', async () => {
  let close!: () => void;
  native.manageAppleSubscriptions.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      close = resolve;
    }),
  );
  const finished = vi.fn();
  const action = mobileRuntime.manageAppleSubscriptions().then(finished);
  await Promise.resolve();

  expect(finished).not.toHaveBeenCalled();
  close();
  await action;

  expect(finished).toHaveBeenCalledTimes(1);
  expect(native.manageAppleSubscriptions).toHaveBeenCalledTimes(1);
});
