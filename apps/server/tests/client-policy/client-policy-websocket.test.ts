import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { ClientPolicyLine } from '@pressay/contracts';
import { expect, it, onTestFinished } from 'vitest';
import WebSocket from 'ws';

import { createApp } from '../../src/app.js';
import { saveClientPolicy } from '../../src/data-access/client-policy.repository.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

useIsolatedDatabase();

async function startSpeechServer(versionLines: ClientPolicyLine) {
  const app = await createApp();
  onTestFinished(() => app.close());
  await saveClientPolicy('pressay-ios', versionLines);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  return address.replace('http:', 'ws:');
}

async function readRejectedUpgrade(socket: WebSocket) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    socket.once('unexpected-response', (_request, response) => resolve(response));
    socket.once('error', reject);
    socket.once('open', () => {
      socket.terminate();
      reject(new Error('预期 WebSocket 握手被拒绝，但连接已建立'));
    });
  });

  try {
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk);
    return { status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) };
  } finally {
    response.destroy();
  }
}

const versionLines = { minimumVersion: '1.1.0', recommendedVersion: '1.2.0' };
const speechPath = '/ws/speech/runs/run-missing?ticket=invalid';

it.each([
  {
    scenario: '缺少身份头',
    headers: {},
    status: 400,
    code: 'invalid_client_header',
  },
  {
    scenario: '身份头格式错误',
    headers: { 'X-DF-Client': 'broken' },
    status: 400,
    code: 'invalid_client_header',
  },
  {
    scenario: '版本低于最低线',
    headers: { 'X-DF-Client': 'pressay-ios/1.0.0' },
    status: 403,
    code: 'client_unsupported',
  },
])('语音 WebSocket $scenario时握手返回 $status $code', async ({ headers, status, code }) => {
  const address = await startSpeechServer(versionLines);

  const socket = new WebSocket(address + speechPath, { headers });
  const response = await readRejectedUpgrade(socket);

  expect(response.status).toBe(status);
  expect(response.body).toMatchObject({ code });
});

it('iOS 版本达到最低线时语音 WebSocket 完成握手，再拒绝无效票据', async () => {
  const address = await startSpeechServer(versionLines);
  const headers = { 'X-DF-Client': 'pressay-ios/1.1.0' };

  const socket = new WebSocket(address + speechPath, { headers });
  try {
    const [reply] = await once(socket, 'message');

    expect(JSON.parse(String(reply))).toMatchObject({ reason: 'unauthorized' });
    if (socket.readyState !== WebSocket.CLOSED) await once(socket, 'close');
  } finally {
    socket.terminate();
  }
});
