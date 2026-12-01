import { afterEach, describe, expect, it, vi } from 'vitest';

import { SpeechError } from '../src/contract.js';
import { createBrowserSocket } from '../src/transport/browser-socket.js';
import {
  createReactNativeSocket,
  isReactNativeRuntime,
} from '../src/transport/react-native-socket.js';

class FakeWebSocket {
  static lastArgs: unknown[] = [];
  readyState = 0;
  constructor(...args: unknown[]) {
    FakeWebSocket.lastArgs = args;
  }
  send(): void {}
  close(): void {}
  addEventListener(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('React Native transport', () => {
  it('navigator.product 标识 RN runtime', () => {
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    expect(isReactNativeRuntime()).toBe(true);
    vi.stubGlobal('navigator', { product: 'Gecko' });
    expect(isReactNativeRuntime()).toBe(false);
  });

  it('RN socket 把 header 传入 WebSocket 连接期参数', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    createReactNativeSocket('wss://dashscope.aliyuncs.com/api-ws/v1/inference', {
      authorization: 'Bearer short-lived',
    });
    expect(FakeWebSocket.lastArgs).toEqual([
      'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
      null,
      { headers: { authorization: 'Bearer short-lived' } },
    ]);
  });

  it('无 header 时 RN socket 不传连接期参数', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    createReactNativeSocket('wss://stt-rt.soniox.com/transcribe-websocket');
    expect(FakeWebSocket.lastArgs).toEqual(['wss://stt-rt.soniox.com/transcribe-websocket']);
  });

  it('RN socket 能设 header 时不读取子协议列表，避免同一凭据发送两次', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    createReactNativeSocket(
      'wss://stt-rt.soniox.com/transcribe-websocket',
      { authorization: 'Bearer short-lived' },
      ['soniox-api-key', 'short-lived'],
    );
    expect(FakeWebSocket.lastArgs).toEqual([
      'wss://stt-rt.soniox.com/transcribe-websocket',
      null,
      { headers: { authorization: 'Bearer short-lived' } },
    ]);
  });

  it('浏览器 socket 有子协议列表时只发子协议，不因 header 需求失败', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    createBrowserSocket(
      'wss://stt-rt.soniox.com/transcribe-websocket',
      { authorization: 'Bearer short-lived' },
      ['soniox-api-key', 'short-lived'],
    );
    expect(FakeWebSocket.lastArgs).toEqual([
      'wss://stt-rt.soniox.com/transcribe-websocket',
      ['soniox-api-key', 'short-lived'],
    ]);
  });

  it('浏览器 socket 对 header 需求保持 fail-fast', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    expect(() =>
      createBrowserSocket('wss://dashscope.aliyuncs.com/api-ws/v1/inference', {
        authorization: 'Bearer short-lived',
      }),
    ).toThrow(SpeechError);
  });

  it('Hermes 残缺 URL polyfill 下 grant 建连不触碰 WHATWG URL', async () => {
    // The property getter for built-in URLs in RN is always marked as not implemented; direct client-side paths are used instead.
    // Using new URL(...).protocol/hostname/searchParams will cause a crash before connection is established.
    class HermesLikeUrl {
      constructor(readonly href: string) {}
      get protocol(): never {
        throw new Error('URL.protocol is not implemented');
      }
      get hostname(): never {
        throw new Error('URL.hostname is not implemented');
      }
      get searchParams(): never {
        throw new Error('URL.searchParams is not implemented');
      }
      toString(): string {
        return this.href;
      }
    }
    vi.stubGlobal('URL', HermesLikeUrl);
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    const { connectSpeechStreamWithGrantUsingSocket } = await import('../src/client.js');
    const urls: string[] = [];
    const stream = connectSpeechStreamWithGrantUsingSocket(
      {
        grant: {
          version: 1,
          provider: 'soniox',
          model: 'stt-rt-v5',
          region: 'us',
          credentialSecret: 'temp:secret-1234567890',
          websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          maxSessionSeconds: 1200,
        },
        sampleRateHz: 16_000,
        handlers: {},
      },
      (url) => {
        urls.push(url);
        return {
          readyState: 0,
          send: () => {},
          close: () => {},
          terminate: () => {},
          onOpen: () => {},
          onMessage: () => {},
          onError: () => {},
          onClose: () => {},
        };
      },
    );
    stream.abort();
    expect(urls).toHaveLength(1);
    expect(urls[0]).toBe('wss://stt-rt.soniox.com/transcribe-websocket');
  });
});
