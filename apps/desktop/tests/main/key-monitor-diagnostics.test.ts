import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodeDevlogRecord } from '@deepflywheel/devlog';
import { afterEach, describe, expect, it, vi } from 'vitest';

const spawnedChildren = vi.hoisted(() => [] as unknown[]);
const spawn = vi.hoisted(() => vi.fn(() => spawnedChildren.shift()));

vi.mock('node:child_process', () => ({ spawn }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/pressay' } }));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ kind: 'development' }),
  isHostNeutralRuntime: () => false,
}));

const { NativeHelper } = await import('../../src/main/system/native-helper.js');
const { createDesktopDevlog } = await import('../../src/main/diagnostics/logger.js');
const { wireKeyMonitorDiagnostics } =
  await import('../../src/main/system/key-monitor-diagnostics.js');

class FakeStream extends EventEmitter {
  readonly write = vi.fn();
}

class FakeChild extends EventEmitter {
  readonly stdin = new FakeStream();
  readonly stdout = new FakeStream();
  readonly stderr = new FakeStream();
  readonly kill = vi.fn();

  send(message: Record<string, unknown>): void {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(message)}\n`));
  }
}

const temporaryDirectories: string[] = [];
const helpers: InstanceType<typeof NativeHelper>[] = [];

afterEach(() => {
  for (const helper of helpers.splice(0)) helper.stop();
  for (const directory of temporaryDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function startHelper(): Promise<{
  child: FakeChild;
  helper: InstanceType<typeof NativeHelper>;
}> {
  const child = new FakeChild();
  spawnedChildren.push(child);
  // Replace process boundaries with child processes in memory; the entry only needs to exist, and protocol parsing and event distribution continue as usual with the real NativeHelper.
  const entry = fileURLToPath(import.meta.url);
  const helper = new NativeHelper({ command: entry, args: [], entry });
  helpers.push(helper);
  const starting = helper.start();
  child.send({ type: 'hello', pid: 7 });
  await starting;
  return { child, helper };
}

describe('快捷键监听诊断（shortcuts 监听、observability 稳定事件）', () => {
  it('残留键剔除与监听状态经 helper 协议落成 Devlog 稳定事件，只含计数与固定枚举', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pressay-key-monitor-'));
    temporaryDirectories.push(directory);
    const logger = createDesktopDevlog({
      NODE_ENV: 'development',
      DEV_LOG_ENABLED: '1',
      DEV_LOG_LEVEL: 'info',
      DEV_LOG_DIR: directory,
    });
    const { child, helper } = await startHelper();
    wireKeyMonitorDiagnostics(helper, logger);

    child.send({
      type: 'key-monitor',
      state: 'stale-keys-pruned',
      namedCount: 0,
      otherCount: 1,
      key: 'A',
    });
    child.send({ type: 'key-monitor', state: 're-enabled' });
    child.send({ type: 'key-monitor', state: 'hook-create-failed:5' });
    child.send({ type: 'key-monitor', state: '/Users/alice 未知状态' });
    await logger.flush();

    const records = readFileSync(path.join(directory, 'desktop.ndjson'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(records.every((record) => decodeDevlogRecord(record).ok)).toBe(true);
    const summary = records.map((record) => ({
      event: record['event.name'],
      level: record['level'],
      attributes: record['attributes'],
    }));

    expect(summary).toEqual([
      {
        event: 'desktop.key_monitor.stale_keys_pruned',
        level: 'warn',
        attributes: expect.objectContaining({
          'key_monitor.named_count': 0,
          'key_monitor.other_count': 1,
        }),
      },
      {
        event: 'desktop.key_monitor.state_changed',
        level: 'warn',
        attributes: expect.objectContaining({ 'key_monitor.state': 're-enabled' }),
      },
      {
        event: 'desktop.key_monitor.state_changed',
        level: 'warn',
        attributes: expect.objectContaining({ 'key_monitor.state': 'hook-create-failed' }),
      },
      {
        event: 'desktop.key_monitor.state_changed',
        level: 'warn',
        attributes: expect.objectContaining({ 'key_monitor.state': 'unknown' }),
      },
    ]);
    const contents = JSON.stringify(records);

    expect(contents).not.toContain('"A"');
    expect(contents).not.toContain('/Users/alice');
  });
});
