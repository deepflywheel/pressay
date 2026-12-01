import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createOwnerEpoch } from '@pressay/local-storage';
import type { CreateClientEventBody } from '@pressay/contracts';
import {
  ClientEventQueue,
  type EventQueueDependencies,
} from '../../src/main/telemetry/client-event-outbox/queue.js';
import { CLIENT_EVENT_OUTBOX_SCHEMA } from '../../src/main/telemetry/client-event-outbox/schema.js';

let directory: string;
let queue: ClientEventQueue;
const owner = createOwnerEpoch();
let deps: EventQueueDependencies;
const body = (): Extract<CreateClientEventBody, { name: 'run_failed' }> => ({
  eventId: randomUUID(),
  name: 'run_failed',
  mode: 'dictation',
  platform: 'macos',
  clientVersion: '1.1.0',
  reason: 'network_unavailable',
  startKeyPressedAt: '2026-10-21T16:03:04.567Z',
  stopKeyToDeliveryMs: null,
});
beforeEach(() => {
  vi.useFakeTimers();
  directory = mkdtempSync(path.join(tmpdir(), 'pressay-events-'));
  owner.bind('a');
  const file = () => path.join(directory, `${owner.ownerId()}.json`);
  deps = {
    guard: () => owner.guard(),
    read: () =>
      existsSync(file())
        ? CLIENT_EVENT_OUTBOX_SCHEMA.parse(JSON.parse(readFileSync(file(), 'utf8')))
        : { entries: [] },
    write: (value) => writeFileSync(file(), JSON.stringify(value)),
    token: vi.fn(async () => `${owner.ownerId()}-token`),
    send: vi.fn(async () => ({ ok: false })),
    failed: vi.fn(),
  };
  queue = new ClientEventQueue(deps);
});
afterEach(() => {
  queue.stop();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

it('断网先落盘，重启后以相同 eventId 补报；确认前始终保留', async () => {
  const event = body();
  deps.send = vi.fn(async () => {
    expect(deps.read().entries[0]?.body.eventId).toBe(event.eventId);
    throw new Error('offline');
  });
  await queue.enqueue(event);

  expect(deps.read().entries).toHaveLength(1);
  queue.stop();
  queue = new ClientEventQueue(deps);
  deps.send = vi.fn(async () => ({ ok: true }));
  await queue.flush();

  expect(deps.send).toHaveBeenCalledWith('a-token', event);
  expect(deps.read().entries).toEqual([]);
});

it('无 token 与服务拒绝保留，恢复后定时补发成功', async () => {
  deps.token = vi.fn(async () => null);
  await queue.enqueue(body());

  expect(deps.send).not.toHaveBeenCalled();
  deps.token = vi.fn(async () => 'a-token');
  await vi.advanceTimersByTimeAsync(30_000);

  expect(deps.read().entries).toHaveLength(1);
  deps.send = vi.fn(async () => ({ ok: true }));
  await vi.advanceTimersByTimeAsync(30_000);

  expect(deps.read().entries).toHaveLength(0);
});

it('取 token 期间换账户不得发出旧事件；旧账户重登后补报', async () => {
  deps.token = vi.fn(async () => {
    owner.bind('b');
    return 'b-token';
  });
  await queue.enqueue(body());

  expect(deps.send).not.toHaveBeenCalled();
  expect(deps.read().entries).toHaveLength(0);
  owner.bind('a');
  deps.token = vi.fn(async () => 'a-token');

  expect(deps.read().entries).toHaveLength(1);
  deps.send = vi.fn(async () => ({ ok: true }));
  await queue.flush();

  expect(deps.read().entries).toHaveLength(0);
});

it('确认迟到不能修改新账户或同账户重登的队列', async () => {
  deps.send = vi.fn(async () => {
    owner.bind(null);
    owner.bind('a');
    return { ok: true };
  });
  await queue.enqueue(body());

  expect(deps.read().entries).toHaveLength(1);
  deps.send = vi.fn(async () => ({ ok: true }));
  await queue.flush();

  expect(deps.read().entries).toHaveLength(0);
});

it('发送中的新事件和观察补报不会被前一条确认删除', async () => {
  const first = body();
  const second = body();
  deps.send = vi.fn(async () => {
    void queue.enqueue(second);
    return { ok: true };
  });
  await queue.enqueue(first);

  expect(deps.read().entries.map((row) => row.body.eventId)).toEqual([second.eventId]);
  deps.send = vi.fn(async () => ({ ok: true }));
  await queue.flush();

  expect(deps.read().entries).toHaveLength(0);
});

it('client-events.json 字段保持兼容', () => {
  expect(Object.keys(CLIENT_EVENT_OUTBOX_SCHEMA.shape).sort()).toEqual(['entries']);
});

it('坏行隔离，其他待发事件仍可恢复', () => {
  const event = body();
  const parsed = CLIENT_EVENT_OUTBOX_SCHEMA.parse({
    entries: [null, { id: randomUUID(), body: { ...event, futureBodyField: true } }],
    future: true,
  });

  expect(parsed.entries[0]?.body).toMatchObject({ ...event, futureBodyField: true });
  expect(parsed.future).toBe(true);
});

it.each(['dictation', 'translation', 'command'] as const)(
  '离线重启与补发保留 %s 模式和交付意图快照',
  async (productMode) => {
    const event = {
      ...body(),
      productMode,
      mode: productMode === 'command' ? ('command' as const) : ('dictation' as const),
      ...(productMode === 'command' ? { deliveryIntent: 'insert' as const } : {}),
    };
    deps.send = vi.fn(async () => ({ ok: false }));
    await queue.enqueue(event);
    queue.stop();
    queue = new ClientEventQueue(deps);
    deps.send = vi.fn(async () => ({ ok: true }));
    await queue.flush();

    expect(deps.send).toHaveBeenCalledWith('a-token', event);
    expect(deps.read().entries).toHaveLength(0);
  },
);

it('七项识别诊断离线持久化后原样补报，不依赖成功里程碑', async () => {
  const event: CreateClientEventBody = {
    ...body(),
    realtimeAsrResult: 'error',
    realtimeAsrFailureStep: 'stream',
    asrFinishWaitMs: 0,
    asrFinishResult: 'closed',
    fileAsrWaitMs: 20041,
    fileAsrFailureStep: 'prepare',
    fileAsrResult: 'recording_empty',
  };
  await queue.enqueue(event);

  expect(deps.read().entries[0]?.body).toEqual(event);
  vi.mocked(deps.send).mockResolvedValue({ ok: true });
  await queue.flush();

  expect(deps.send).toHaveBeenLastCalledWith('a-token', event);
  expect(deps.read().entries).toEqual([]);
});
