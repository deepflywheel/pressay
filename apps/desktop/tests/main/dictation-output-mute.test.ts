import { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';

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

it('启动时同步请求静音，停止后等原生进程关闭才播放最新回执', () => {
  const { mute, launch, children } = harness();
  const complete = vi.fn();
  const attention = vi.fn();
  mute.start();
  expect(launch).toHaveBeenCalledOnce();
  mute.stop();
  mute.afterRestore(complete);
  mute.stop();
  mute.afterRestore(attention);
  expect(complete).not.toHaveBeenCalled();
  expect(attention).not.toHaveBeenCalled();
  children[0]!.emit('close', 0);
  expect(complete).not.toHaveBeenCalled();
  expect(attention).toHaveBeenCalledOnce();
  mute.afterRestore(complete);
  expect(complete).toHaveBeenCalledOnce();
});

it('恢复期间重启又取消，旧提示音和新静音进程都不应出现', () => {
  const { mute, launch, children } = harness();
  const play = vi.fn();
  mute.start();
  mute.stop();
  mute.afterRestore(play);
  mute.start();
  mute.stop();
  children[0]!.emit('close', 0);
  expect(launch).toHaveBeenCalledOnce();
  expect(play).not.toHaveBeenCalled();
});

it('静音进程启动同步失败不影响录音，回执立即播放且下次可重试', () => {
  const { mute, launch, report } = harness();
  launch.mockImplementationOnce(() => {
    throw new Error('helper unavailable');
  });
  const play = vi.fn();
  mute.start();
  mute.stop();
  mute.afterRestore(play);
  expect(play).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith(expect.stringContaining('helper unavailable'));
  mute.start();
  expect(launch).toHaveBeenCalledTimes(2);
});

it('录音结束时关闭管道；再次开始录音后等待旧进程恢复输出才启动新进程', () => {
  const { mute, launch, children } = harness();
  mute.start();
  mute.start();
  expect(launch).toHaveBeenCalledTimes(1);
  mute.stop();
  expect(children[0]?.stdin.writableEnded).toBe(true);
  const play = vi.fn();
  mute.afterRestore(play);
  mute.start();
  expect(launch).toHaveBeenCalledTimes(1);
  children[0]?.emit('close', 0);
  expect(play).not.toHaveBeenCalled();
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
