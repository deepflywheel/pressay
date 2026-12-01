import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { cleanupE2eResources, trackServerConnections } from '../../e2e/resource-cleanup.js';

describe('E2E resource cleanup', () => {
  it('忽略未创建的资源及同步 teardown 失败', async () => {
    const appFailure = new Error('secondary app close failure');
    const connectionFailure = new Error('secondary socket close failure');
    const profileFailure = new Error('secondary profile removal failure');

    await expect(
      cleanupE2eResources({
        app: {
          close: () => {
            throw appFailure;
          },
        },
        userDataDirectory: '/never-remove-this-fixture-path',
        servers: [undefined],
        closeServerConnections: [
          undefined,
          () => {
            throw connectionFailure;
          },
        ],
        removeUserDataDirectory: () => {
          throw profileFailure;
        },
      }),
    ).resolves.toBeUndefined();
  });

  it('破坏升级的插槽前关闭服务器并移除拥有者资料', async () => {
    const profile = mkdtempSync(path.join(tmpdir(), 'pressay-cleanup-test-'));
    writeFileSync(path.join(profile, 'owned'), 'fixture');
    const server = createServer();
    const closeConnections = trackServerConnections(server);
    server.on('upgrade', (_request, socket) => {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n\r\n',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('测试服务器端口不存在');
    const client = connect(address.port, '127.0.0.1');
    client.write(
      'GET /ws HTTP/1.1\r\n' +
        'Host: 127.0.0.1\r\n' +
        'Connection: Upgrade\r\n' +
        'Upgrade: websocket\r\n' +
        'Sec-WebSocket-Key: dGVzdA==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n',
    );
    await new Promise<void>((resolve, reject) => {
      client.once('data', () => resolve());
      client.once('error', reject);
    });
    const clientClosed = new Promise<void>((resolve) => client.once('close', () => resolve()));

    await cleanupE2eResources({
      userDataDirectory: profile,
      servers: [server],
      closeServerConnections: [closeConnections],
    });
    await clientClosed;

    expect(server.listening).toBe(false);
    expect(client.destroyed).toBe(true);
    expect(() => writeFileSync(path.join(profile, 'after-cleanup'), 'no')).toThrow();
  });

  it('终止拥有子进程若关闭操作在进程实际退出前完成', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    await once(child, 'spawn');
    const exited = once(child, 'exit');
    const kill = vi.spyOn(child, 'kill');
    try {
      await cleanupE2eResources({
        app: { close: async () => undefined, process: () => child },
        appCloseTimeoutMs: 30,
      });
      await exited;

      expect(kill).toHaveBeenCalledWith('SIGKILL');
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  it('持续通过所有已拥有的应用、套接字和配置文件，直到第一个应用挂起', async () => {
    const events: string[] = [];
    const profiles = [0, 1].map(() =>
      mkdtempSync(path.join(tmpdir(), 'pressay-cleanup-multiple-')),
    );
    await cleanupE2eResources({
      apps: [
        {
          close: () => new Promise<void>(() => undefined),
          process: () => ({
            exitCode: null,
            kill: (signal = 'SIGTERM') => {
              events.push(signal);
              return true;
            },
          }),
        },
        {
          close: async () => {
            events.push('second-app-closed');
          },
        },
      ],
      appCloseTimeoutMs: 5,
      closeServerConnections: [
        () => {
          events.push('connections-closed');
        },
      ],
      userDataDirectories: profiles,
    });

    expect(events).toEqual(['SIGKILL', 'second-app-closed', 'connections-closed']);
    expect(profiles.map((directory) => existsSync(directory))).toEqual([false, false]);
  });
});
