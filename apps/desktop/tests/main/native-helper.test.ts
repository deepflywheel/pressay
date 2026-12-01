import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnedChildren = vi.hoisted(() => [] as unknown[]);
const spawn = vi.hoisted(() => vi.fn(() => spawnedChildren.shift()));

vi.mock('node:child_process', () => ({ spawn }));
vi.mock('node:fs', () => ({ existsSync: () => true }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/pressay' } }));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ kind: 'development' }),
  isHostNeutralRuntime: () => false,
}));

const { NativeHelper } = await import('../../src/main/system/native-helper.js');

class FakeStream extends EventEmitter {
  readonly write = vi.fn();
  override removeAllListeners(event?: string): this {
    return super.removeAllListeners(event);
  }
}

class FakeChild extends EventEmitter {
  readonly stdin = new FakeStream();
  readonly stdout = new FakeStream();
  readonly stderr = new FakeStream();
  readonly kill = vi.fn();
}

let helper: InstanceType<typeof NativeHelper>;

beforeEach(() => {
  vi.clearAllMocks();
  spawnedChildren.length = 0;
  helper = new NativeHelper();
});

afterEach(() => helper.stop());

function queueChild(): FakeChild {
  const child = new FakeChild();
  spawnedChildren.push(child);
  return child;
}

function sayHello(child: FakeChild, pid = 42): void {
  child.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'hello', pid })}\n`));
}

function reply(child: FakeChild, id: string, data: Record<string, unknown>): void {
  child.stdout.emit(
    'data',
    Buffer.from(`${JSON.stringify({ type: 'result', id, ok: true, data })}\n`),
  );
}

describe('NativeHelper lifecycle', () => {
  it('spawn 不等于可用，收到 hello 后才完成启动', async () => {
    const child = queueChild();
    let ready = false;

    const starting = helper.start().then(() => {
      ready = true;
    });
    await Promise.resolve();

    expect(ready).toBe(false);
    expect(helper.isRunning).toBe(false);

    sayHello(child);
    await starting;

    expect(ready).toBe(true);
    expect(helper.isRunning).toBe(true);
  });

  it('hello 前发起的权限请求会等待，不会写进尚未就绪的进程', async () => {
    const child = queueChild();
    const permissions = helper.permissions();

    await Promise.resolve();

    expect(child.stdin.write).not.toHaveBeenCalled();

    sayHello(child);
    await Promise.resolve();
    const request = JSON.parse(String(child.stdin.write.mock.calls[0]?.[0])) as { id: string };
    reply(child, request.id, {
      accessibility: true,
      microphone: 'granted',
      keyMonitorRunning: false,
    });

    await expect(permissions).resolves.toMatchObject({ accessibility: true });
  });

  it('并发重启合并为一轮，并在新进程 ready 后才广播 restarted', async () => {
    const first = queueChild();
    const second = queueChild();
    const restarted = vi.fn();
    helper.on('restarted', restarted);
    const starting = helper.start();
    sayHello(first);
    await starting;

    const one = helper.restart();
    const two = helper.restart();

    expect(one).toBe(two);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(restarted).not.toHaveBeenCalled();

    sayHello(second);
    await one;

    expect(restarted).toHaveBeenCalledOnce();
    expect(first.kill).toHaveBeenCalledOnce();
  });

  it('跨 Profile 暂停会释放进程，并允许之后重新启动', async () => {
    const first = queueChild();
    const firstStart = helper.start();
    sayHello(first);
    await firstStart;

    helper.suspend();

    expect(first.kill).toHaveBeenCalledOnce();
    expect(helper.isRunning).toBe(false);

    const second = queueChild();
    const secondStart = helper.start();
    sayHello(second);
    await secondStart;

    expect(helper.isRunning).toBe(true);
  });

  it('注入命令把预期控件标识交给原生层做最后一刻校验', async () => {
    const child = queueChild();
    const inserting = helper.insertText('测试', {
      expectedTargetId: 'target-42',
      requireEmptySelection: true,
    });
    sayHello(child);
    await Promise.resolve();

    const request = JSON.parse(String(child.stdin.write.mock.calls[0]?.[0])) as {
      id: string;
      cmd: string;
      expectedTargetId: string;
    };

    expect(request).toMatchObject({
      cmd: 'insert-text',
      text: '测试',
      expectedTargetId: 'target-42',
      requireEmptySelection: true,
    });
    reply(child, request.id, { inserted: false, reason: 'target_changed' });

    await expect(inserting).resolves.toEqual({
      inserted: false,
      reason: 'target_changed',
    });
  });

  it('注入等目标读取正文：普通请求的 5 秒超时之后到达的结果仍被接收，未被读取如实回报', async () => {
    // The helper waits up to 3 seconds for the read, so the result can arrive after the ordinary request timeout.
    vi.useFakeTimers();
    try {
      const child = queueChild();
      const inserting = helper.insertText('目标正忙');
      sayHello(child);
      await vi.advanceTimersByTimeAsync(0);
      const request = JSON.parse(String(child.stdin.write.mock.calls[0]?.[0])) as { id: string };

      await vi.advanceTimersByTimeAsync(5_500);
      reply(child, request.id, {
        inserted: false,
        reason: 'paste_not_consumed',
        precheckMs: 4,
        readWaitMs: 3_000,
        readerApp: 'QQ',
        skippedReaderApp: 'msrdc',
      });

      // Two stages of time-consuming operations are passed through directly based on the result (security checks before pressing keys, ⌘V to the target for retrieval), used for diagnosing delays in delivery splitting.
      // Windows also reports the reader process: the read signal only proves that someone has read it, but it's necessary to distinguish whether it's the target.
      await expect(inserting).resolves.toEqual({
        inserted: false,
        reason: 'paste_not_consumed',
        precheckMs: 4,
        readWaitMs: 3_000,
        readerApp: 'QQ',
        skippedReaderApp: 'msrdc',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('宿主输入焦点事件去重更新快照，helper 退出时归零', async () => {
    const child = queueChild();
    const changed = vi.fn();
    helper.on('host-input-focus', changed);
    const starting = helper.start();
    sayHello(child);
    await starting;

    child.stdout.emit(
      'data',
      Buffer.from(`${JSON.stringify({ type: 'host-input-focus', hostInputFocused: true })}\n`),
    );
    child.stdout.emit(
      'data',
      Buffer.from(`${JSON.stringify({ type: 'host-input-focus', hostInputFocused: true })}\n`),
    );

    expect(helper.hostInputFocused).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenLastCalledWith(true);

    child.emit('exit');

    expect(helper.hostInputFocused).toBe(false);
    expect(changed).toHaveBeenLastCalledWith(false);
  });
});
