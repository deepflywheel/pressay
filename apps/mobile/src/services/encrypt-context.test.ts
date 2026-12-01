import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = { sealContext: vi.fn<(json: string, key: string) => string>() };
const ios = () =>
  ({ Platform: { OS: 'ios' }, NativeModules: { PressayMobileRuntime: native } }) as never;

import { encryptContext } from './encrypt-context';

describe('encryptContext on iOS', () => {
  beforeEach(() => native.sealContext.mockReset());

  it('seals through the native PressayContextSealer and keeps the shared envelope', () => {
    const envelope = { _encrypted: true, _v: 1, _type: 'json', _key: 'a2V5', _data: 'ZGF0YQ==' };
    native.sealContext.mockReturnValue(JSON.stringify(envelope));
    expect(
      encryptContext(
        { input: { before: '你好' }, appId: 'com.apple.MobileSMS' } as never,
        'PEM',
        ios,
      ),
    ).toEqual(envelope);
    expect(native.sealContext).toHaveBeenCalledWith(
      JSON.stringify({ input: { before: '你好' }, appId: 'com.apple.MobileSMS' }),
      'PEM',
    );
  });

  it('treats a failed native seal or a missing key as absent context', () => {
    native.sealContext.mockReturnValue('');
    expect(encryptContext({ input: { before: 'x' } } as never, 'PEM', ios)).toBeNull();
    expect(encryptContext({ input: { before: 'x' } } as never, undefined, ios)).toBeNull();
    expect(native.sealContext).toHaveBeenCalledTimes(1);
  });
});
