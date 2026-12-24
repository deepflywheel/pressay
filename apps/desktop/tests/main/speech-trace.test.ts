import { channel } from 'node:diagnostics_channel';
import { EventEmitter } from 'node:events';
import { createServer, get } from 'node:http';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import {
  beginSpeechTrace,
  startAttempt,
  freezeSpeechTrace,
  traceRequest,
} from '../../src/main/diagnostics/speech-trace.js';

it('真实本机连接逐次记录解析、TCP、升级和并发文件请求的状态，不采集地址和响应正文', async () => {
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/limited' ? 429 : 200);
    res.end('private response');
  });
  server.on('upgrade', (_request, socket) => {
    socket.end(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing address');
  const url = 'http://localhost:' + address.port;
  try {
    beginSpeechTrace('one');
    const realtime = startAttempt('one', 'realtime', 'soniox')!;
    await realtime.run(
      () =>
        new Promise<void>((resolve, reject) => {
          const req = get(url, {
            family: 4,
            headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
          });
          req.on('upgrade', (_res, socket) => {
            socket.destroy();
            resolve();
          });
          req.on('error', reject);
        }),
    );
    realtime.end();
    await Promise.all(
      ['/limited', '/private'].map((path) =>
        traceRequest(startAttempt('one', 'file_request', 'elevenlabs'), async () =>
          (await fetch(url + path)).text(),
        ),
      ),
    );
    const rows = freezeSpeechTrace('one').speechTrace!;
    expect(rows[0]).toMatchObject({
      kind: 'realtime',
      provider: 'soniox',
      lookupMs: expect.any(Number),
      connectMs: expect.any(Number),
      headersMs: expect.any(Number),
      status: 101,
    });
    expect(rows[1]).toMatchObject({
      status: 429,
      error: 'http_error',
      sentMs: expect.any(Number),
      headersMs: expect.any(Number),
    });
    expect(rows[2]).toMatchObject({ status: 200, stage: 'done' });
    expect(JSON.stringify(rows)).not.toMatch(/localhost|private|limited|127\.0\.0\.1/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
it('TLS 错误停在握手阶段，迟到成功和旧任务不能污染下一轮', () => {
  beginSpeechTrace('old');
  const a = startAttempt('old', 'realtime', 'soniox')!;
  const socket = new EventEmitter();
  a.run(() => channel('net.client.socket').publish({ socket }));
  socket.emit('lookup', null);
  socket.emit('connect');
  a.failed({ code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'private' });
  a.end();
  socket.emit('secureConnect');
  const frozen = freezeSpeechTrace('old');
  expect(frozen.speechTrace?.[0]).toMatchObject({ stage: 'tls', error: 'tls_error' });
  expect(frozen.speechTrace?.[0]).not.toHaveProperty('secureMs');
  beginSpeechTrace('new');
  expect(startAttempt('old', 'ticket')).toBeUndefined();
  expect(freezeSpeechTrace('old')).toEqual({});
  expect(freezeSpeechTrace('new')).toEqual({});
});
it('重复取票保留首尾并标明截断，未知错误码及其消息不可进入终态', async () => {
  beginSpeechTrace('limit');
  const a = startAttempt('limit', 'ticket')!;
  await expect(
    traceRequest(a, () => Promise.reject({ code: 'private', message: 'private' })),
  ).rejects.toMatchObject({ code: 'private' });
  for (let i = 0; i < 20; i++) startAttempt('limit', 'file_grant')?.end('timeout');
  const rows = freezeSpeechTrace('limit').speechTrace!;
  expect(rows).toHaveLength(16);
  expect(rows[0]).toMatchObject({ truncated: true, kind: 'ticket', error: 'unknown' });
  expect(JSON.stringify(rows)).not.toContain('private');
});
