import { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';

import { DictationOutputMute } from '../../src/main/system/dictation-output-mute.js';

vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger: { log: vi.fn() } }));
vi.mock('../../src/main/system/native-helper.js', () => ({}));

function harness() {
  const children: (EventEmitter & { stdin: PassThrough })[] = [];
  const launch = vi.fn(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough() });
    children.push(child);
    return child as unknown as ChildProcess;
  });
  const report = vi.fn();
  return { mute: new DictationOutputMute(launch, report), launch, report, children };
}

afterEach(() => vi.useRealTimers());

it('准备音播放期间取消录音，延时任务不会再静音系统输出', () => {
  vi.useFakeTimers();
  const { mute, launch } = harness();
  mute.start(250);
  vi.advanceTimersByTime(200);
  mute.stop();
  vi.advanceTimersByTime(250);
  expect(launch).not.toHaveBeenCalled();
});

it('录音结束时关闭管道；再次开始录音后等待旧进程恢复输出才启动新进程', () => {
  const { mute, launch, children } = harness();
  mute.start();
  mute.start();
  expect(launch).toHaveBeenCalledTimes(1);
  mute.stop();
  expect(children[0]?.stdin.writableEnded).toBe(true);
  mute.start();
  expect(launch).toHaveBeenCalledTimes(1);
  children[0]?.emit('close', 0);
  expect(launch).toHaveBeenCalledTimes(2);
  mute.stop();
  children[1]?.emit('close', 0);
  expect(launch).toHaveBeenCalledTimes(2);
});

it('原生静音进程异常退出时只记录日志，下一次录音可以重新尝试', () => {
  const { mute, launch, report, children } = harness();
  mute.start();
  children[0]?.emit('close', 1);
  expect(report).toHaveBeenCalledOnce();
  expect(launch).toHaveBeenCalledOnce();
  mute.stop();
  mute.start();
  expect(launch).toHaveBeenCalledTimes(2);
});
