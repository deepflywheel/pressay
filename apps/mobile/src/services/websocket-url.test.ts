import { describe, expect, it } from 'vitest';

import { makeWebSocketUrl } from './websocket-url';

describe('makeWebSocketUrl', () => {
  it('把本地 HTTP origin 转为 WebSocket 地址', () => {
    expect(makeWebSocketUrl('http://10.0.2.2:10040', '/ws/speech/runs/run-1', 'a+b/c')).toBe(
      'ws://10.0.2.2:10040/ws/speech/runs/run-1?ticket=a%2Bb%2Fc',
    );
  });

  it('把生产 HTTPS origin 转为安全 WebSocket 地址', () => {
    expect(makeWebSocketUrl('https://api.pressay.ai/', '/ws/speech/runs/run-1', 'ticket')).toBe(
      'wss://api.pressay.ai/ws/speech/runs/run-1?ticket=ticket',
    );
  });
});
