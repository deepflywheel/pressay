import { beforeEach, expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({
  openOpus: vi.fn(),
  writeOpus: vi.fn(),
  finishOpus: vi.fn(),
  freeOpus: vi.fn(),
}));
vi.mock('react-native', () => ({
  NativeModules: { PressayRecordings: native },
  Platform: { OS: 'ios', Version: 26 },
  NativeEventEmitter: class {},
  TurboModuleRegistry: { get: () => null },
  Linking: {},
  PermissionsAndroid: {},
}));
import { createLiveAudioEncoding } from './mobile-runtime';
beforeEach(() => {
  vi.resetAllMocks();
  native.openOpus.mockReturnValue('encoder-one');
  native.writeOpus.mockReturnValue('T2dnUw==');
  native.finishOpus.mockReturnValue('RU9T');
});
it('桥接按各流身份传 PCM 并复制编码字节，取消只释放一次', () => {
  const encoding = createLiveAudioEncoding();
  const first = encoding.create();
  native.openOpus.mockReturnValueOnce('encoder-two');
  const second = encoding.create();

  expect([...first.encode(new Uint8Array([1, 0, 2, 0]))]).toEqual([79, 103, 103, 83]);
  expect(native.writeOpus).toHaveBeenCalledWith('encoder-one', 'AQACAA==');
  expect([...second.finish()]).toEqual([69, 79, 83]);
  expect(native.finishOpus).toHaveBeenCalledWith('encoder-two');
  first.free();
  first.free();

  expect(native.freeOpus).toHaveBeenCalledExactlyOnceWith('encoder-one');
  expect(() => first.encode(new Uint8Array(2))).toThrow('audio_encoding_failed');
  second.free();
});
it('空输出是合法缓冲，原生空值是编码失败，两者不能混淆', () => {
  const encoder = createLiveAudioEncoding().create();
  native.writeOpus.mockReturnValueOnce('');

  expect(encoder.encode(new Uint8Array(2))).toHaveLength(0);
  native.writeOpus.mockReturnValueOnce(null);

  expect(() => encoder.encode(new Uint8Array(2))).toThrow('audio_encoding_failed');
  native.finishOpus.mockReturnValueOnce(null);

  expect(() => encoder.finish()).toThrow('audio_encoding_failed');
  encoder.free();
  native.openOpus.mockReturnValueOnce(null);

  expect(() => createLiveAudioEncoding().create()).toThrow('audio_encoding_failed');
});
