import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { NotificationScheduler } from '../src/index.js';

type NotificationPolicy = ReturnType<
  ConstructorParameters<typeof NotificationScheduler<string, string>>[0]
>;

type NotificationEvent = {
  at: number;
  expected: string | null;
} & (
  | {
      op: 'post';
      key: string;
      content: string;
      fifo: boolean;
      priority: number;
      duration: number | null;
    }
  | { op: 'remove'; key: string }
  | { op: 'removeToken'; token: string }
  | { op: 'update'; key: string; content: string }
  | { op: 'visible'; visible: boolean }
  | { op: 'clear' | 'tick' }
);

const scenarios = JSON.parse(
  readFileSync(new URL('../fixtures/scenarios.json', import.meta.url), 'utf8'),
) as { name: string; events: NotificationEvent[] }[];

afterEach(() => vi.useRealTimers());

describe('三语言通知调度场景', () => {
  it.each(scenarios)('$name', ({ name, events }) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const policies = new Map<string, NotificationPolicy>();
    const tokens = new Map<string, string>();
    const scheduler = new NotificationScheduler<string, string>(
      (id) => policies.get(id)!,
      'test',
      () => scheduler.reconcileTimer(),
    );
    let now = 0;
    for (const event of events) {
      vi.advanceTimersByTime(event.at - now);
      now = event.at;
      switch (event.op) {
        case 'post': {
          policies.set(event.key, {
            fifo: event.fifo,
            priority: event.priority,
            durationMs: event.duration,
          });
          const entry = scheduler.post(event.key, event.content);
          tokens.set(event.content, entry.instanceId);
          break;
        }
        case 'remove':
          scheduler.removeId(event.key);
          break;
        case 'removeToken':
          scheduler.remove(tokens.get(event.token)!);
          break;
        case 'update': {
          const entry = scheduler.entryForId(event.key)!;
          const token = entry.instanceId;
          scheduler.update(token, event.content);
          expect(scheduler.entryForId(event.key)?.instanceId).toBe(token);
          break;
        }
        case 'visible':
          scheduler.setVisible(event.visible);
          break;
        case 'clear':
          scheduler.clear();
          break;
        case 'tick':
          break;
        default:
          throw new Error(`未知通知场景事件：${JSON.stringify(event)}`);
      }
      scheduler.reconcileTimer();
      expect(scheduler.current()?.content ?? null, `${name} @ ${now}ms，事件：${event.op}`).toBe(
        event.expected,
      );
    }
    scheduler.clear();
    expect(vi.getTimerCount()).toBe(0);
  });
});
