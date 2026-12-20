import type { VoiceCaptureClock } from '../../../src/shared/ipc-contract.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeNode {
  static instances: FakeNode[] = [];
  readonly port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: vi.fn(),
    close: vi.fn(),
  };
  onprocessorerror: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  constructor(
    readonly context: FakeContext,
    readonly name: string,
    readonly options: unknown,
  ) {
    FakeNode.instances.push(this);
  }
  samples(samples: Float32Array, startFrame: number): void {
    this.port.onmessage?.({ data: { type: 'samples', samples, startFrame } });
  }
}
class FakeContext {
  static instances: FakeContext[] = [];
  state = 'running';
  sampleRate = 48_000;
  currentTime = 1;
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => undefined) };
  source = { connect: vi.fn(), disconnect: vi.fn() };
  analyser = {
    fftSize: 1024,
    smoothingTimeConstant: 0,
    frequencyBinCount: 512,
    getFloatTimeDomainData: vi.fn((data: Float32Array) => {
      data.fill(0);
    }),
    context: this,
    disconnect: vi.fn(),
    getByteFrequencyData: vi.fn((data: Uint8Array) => {
      data.fill(0);
    }),
  };
  createAnalyser = vi.fn(() => this.analyser);
  createMediaStreamSource = vi.fn(() => this.source);
  resume = vi.fn(async () => undefined);
  constructor() {
    FakeContext.instances.push(this);
  }
}
const stopTrack = vi.fn();
const stream = { getTracks: () => [{ stop: stopTrack }] };
const getUserMedia = vi.fn(async () => stream);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  FakeNode.instances = [];
  FakeContext.instances = [];
  stopTrack.mockReset();
  getUserMedia.mockReset().mockResolvedValue(stream);
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('AudioWorkletNode', FakeNode);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function capture(readClock?: () => Promise<VoiceCaptureClock | null>) {
  const { MicrophoneCapture } = await import('../../../src/renderer/audio/microphone-capture.js');
  const samples = vi.fn();
  const error = vi.fn();
  const microphone = new MicrophoneCapture(samples, error, readClock);
  await microphone.open('mic-1');
  return {
    microphone,
    samples,
    error,
    node: FakeNode.instances.at(-1)!,
    context: FakeContext.instances[0]!,
  };
}

describe('AudioWorklet 采音生命周期', () => {
  it('pressay-rf-2026-10-30-2：停止后排空授权尾样本、裁切跨界量子并忽略停止后音频', async () => {
    const { microphone, samples, node, context } = await capture();

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        deviceId: { exact: 'mic-1' },
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    node.samples(new Float32Array(128).fill(0.1), 47_744);
    const seal = microphone.seal();

    expect(stopTrack).toHaveBeenCalledOnce();
    expect(context.source.disconnect).toHaveBeenCalledOnce();
    const finished = vi.fn();
    void seal.then(finished);
    node.samples(new Float32Array(128).fill(0.2), 47_872);
    node.samples(new Float32Array(128).fill(0.3), 47_968);
    node.samples(new Float32Array(128).fill(0.4), 48_000);
    await Promise.resolve();

    expect(finished).not.toHaveBeenCalled();
    expect(samples.mock.calls.map(([input]) => input.length)).toEqual([128, 128, 32]);
    expect(samples.mock.calls[2]![1]).toBe(48_000);
    node.port.onmessage?.({ data: { type: 'sealed' } });
    await seal;

    expect(node.port.close).toHaveBeenCalledOnce();
    expect(node.disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['native', 5025],
    ['main-monotonic', 7025],
  ] as const)(
    '停止晚到 200ms，%s 边界裁掉已收到与未送达的越界样本',
    async (clockId, stopAtTicks) => {
      const clock = {
        mainAtTicks: 7000,
        native: { atTicks: 5000, clockId: 'native' },
        capturing: true,
      };
      let finishRead!: (value: VoiceCaptureClock) => void;
      const readClock = vi
        .fn<() => Promise<VoiceCaptureClock>>()
        .mockResolvedValueOnce(clock)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishRead = resolve;
            }),
        );
      const { microphone, node, samples, context } = await capture(readClock);
      await vi.advanceTimersByTimeAsync(0);
      context.currentTime = 1.225;
      node.samples(new Float32Array(1024).fill(0.1), 48000);
      node.samples(new Float32Array(1024).fill(0.2), 49024);
      node.samples(new Float32Array(8192).fill(0.3), 50048);
      expect(readClock).toHaveBeenCalledTimes(2);
      // Main already observed stop, though its IPC has not reached the renderer yet.
      finishRead({ ...clock, capturing: false });
      await vi.advanceTimersByTimeAsync(0);
      node.samples(new Float32Array(128).fill(0.4), 58240);
      expect(samples).not.toHaveBeenCalled();
      const sealed = microphone.seal({ runId: 'run', clockId, stopAtTicks });
      expect(stopTrack).toHaveBeenCalledOnce();
      node.samples(new Float32Array(128).fill(0.5), 58368);
      node.port.onmessage?.({ data: { type: 'sealed' } });
      await sealed;
      expect(samples.mock.calls.map(([block]) => block.length)).toEqual([1024, 176]);
      expect(samples.mock.calls[1]![0]).toEqual(new Float32Array(176).fill(0.2));
    },
  );

  it('时钟不同则拒绝封口，不按停止消息到达时间放行', async () => {
    const { microphone, node, samples } = await capture(async () => ({
      mainAtTicks: 1000,
      native: { clockId: 'new', atTicks: 8000 },
      capturing: true,
    }));
    node.samples(new Float32Array(128), 48000);
    const sealed = microphone.seal({ runId: 'run', clockId: 'old', stopAtTicks: 9000 });
    node.port.onmessage?.({ data: { type: 'sealed' } });
    await expect(sealed).rejects.toThrow('Capture clock changed');
    expect(samples).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledOnce();
  });

  it('时钟回执只放行请求前已经采集的样本，取消后迟到回执无效', async () => {
    let receipt!: (sample: VoiceCaptureClock) => void;
    const { microphone, node, samples, context } = await capture(
      () =>
        new Promise((resolve) => {
          receipt = resolve;
        }),
    );
    node.samples(new Float32Array(128), 47872);
    node.samples(new Float32Array(128), 48000);
    context.currentTime = 1.1;
    receipt({ mainAtTicks: 1, capturing: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(samples).toHaveBeenCalledOnce();
    node.samples(new Float32Array(128), 52672);
    microphone.dispose();
    receipt({ mainAtTicks: 101, capturing: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(samples).toHaveBeenCalledOnce();
  });

  it('每轮节点独立，模块只加载一次；取消后的旧消息不进入下一轮', async () => {
    const first = await capture();
    const late = first.node.port.onmessage!;
    first.microphone.dispose();
    const second = await capture();
    late({ data: { type: 'samples', samples: new Float32Array(128), startFrame: 0 } });
    second.node.samples(new Float32Array(64), 0);

    expect(first.samples).not.toHaveBeenCalled();
    expect(second.samples).toHaveBeenCalledOnce();
    expect(first.context.audioWorklet.addModule).toHaveBeenCalledOnce();
    expect(FakeNode.instances).toHaveLength(2);
    second.microphone.dispose();
  });

  it('取消时尚未返回的麦克风轨道到达后立即释放', async () => {
    const { MicrophoneCapture } = await import('../../../src/renderer/audio/microphone-capture.js');
    let opened!: (value: typeof stream) => void;
    getUserMedia.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          opened = resolve;
        }),
    );
    const microphone = new MicrophoneCapture(vi.fn(), vi.fn());
    const opening = microphone.open(null);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    microphone.dispose();
    opened(stream);
    await opening;

    expect(stopTrack).toHaveBeenCalledOnce();
    expect(FakeNode.instances).toHaveLength(0);
  });

  it('模块加载失败不打开麦克风，下一轮可以重试', async () => {
    const { MicrophoneCapture } = await import('../../../src/renderer/audio/microphone-capture.js');
    // Failed to inject the first module.
    vi.stubGlobal(
      'AudioContext',
      class extends FakeContext {
        constructor() {
          super();
          this.audioWorklet.addModule.mockRejectedValueOnce(new Error('load failed'));
        }
      },
    );
    const failed = new MicrophoneCapture(vi.fn(), vi.fn());

    await expect(failed.open(null)).rejects.toThrow('load failed');
    expect(getUserMedia).not.toHaveBeenCalled();
    const next = new MicrophoneCapture(vi.fn(), vi.fn());
    await next.open(null);

    expect(getUserMedia).toHaveBeenCalledOnce();
    next.dispose();
  });

  it('封口超时显性失败并清理资源；processor 异常不会静默录制无声', async () => {
    const { microphone, node, error } = await capture();
    node.onprocessorerror?.();

    expect(error).toHaveBeenCalledOnce();
    const seal = microphone.seal();
    const rejected = expect(seal).rejects.toThrow('采音封口超时');
    await vi.advanceTimersByTimeAsync(1_000);
    await rejected;

    expect(node.port.close).toHaveBeenCalledOnce();
    expect(stopTrack).toHaveBeenCalledOnce();
  });
});

it('真实 processor 支持可变量子、复制可转移采样、静音输出并按序封口', () => {
  const posted: Array<{
    data: { type: string; samples?: Float32Array; startFrame?: number };
    transfer?: ArrayBuffer[];
  }> = [];
  const port = {
    onmessage: null as ((event: { data: { type: string } }) => void) | null,
    postMessage: (data: (typeof posted)[number]['data'], transfer?: ArrayBuffer[]) =>
      posted.push({ data, transfer }),
  };
  let Processor!: new () => {
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  };
  const scope = {
    AudioWorkletProcessor: class {
      port = port;
    },
    currentFrame: 10,
    registerProcessor: (name: string, ctor: typeof Processor) => {
      expect(name).toBe('pressay-capture');
      Processor = ctor;
    },
  };
  runInNewContext(
    readFileSync(
      new URL('../../../src/renderer/audio/capture-processor.js', import.meta.url),
      'utf8',
    ),
    scope,
  );
  const processor = new Processor();
  const output = new Float32Array(256);
  for (const length of [128, 256, 17]) {
    const input = new Float32Array(length).fill(0.25);
    expect(processor.process([[input]], [[output]])).toBe(true);
    const message = posted.at(-1)!;
    expect(message.data.samples).toEqual(input);
    expect(message.data.samples).not.toBe(input);
    expect(message.transfer).toEqual([message.data.samples!.buffer]);
    expect(message.data.startFrame).toBe(10);
  }

  expect(output.every((sample) => sample === 0)).toBe(true);
  processor.process([[]], [[output]]);

  expect(posted).toHaveLength(3);
  port.onmessage!({ data: { type: 'seal' } });

  expect(posted.at(-1)!.data).toEqual({ type: 'sealed' });
  expect(processor.process([[new Float32Array(128)]], [[output]])).toBe(false);
  expect(posted).toHaveLength(4);
});

it('人声强度与本轮采音同生共灭，不改动 PCM；停止后清空', async () => {
  const { microphone, context, node, samples } = await capture();
  context.analyser.getByteFrequencyData.mockImplementation((data) => {
    data.fill(128);
  });

  expect(context.createAnalyser).toHaveBeenCalledOnce();
  expect(context.analyser.fftSize).toBe(2048);
  expect(context.analyser.smoothingTimeConstant).toBe(0.7);
  expect(context.source.connect).toHaveBeenCalledWith(context.analyser);
  const meter = microphone.meter();

  expect(meter.level).toBeGreaterThan(0);

  const pcm = new Float32Array([0.1, -0.2]);
  node.samples(pcm, 0);

  expect(samples.mock.calls[0]![0]).toEqual(pcm);
  microphone.dispose();

  expect(context.analyser.disconnect).toHaveBeenCalledOnce();
  expect(microphone.meter()).toEqual({ level: 0, activity: 0 });
});
