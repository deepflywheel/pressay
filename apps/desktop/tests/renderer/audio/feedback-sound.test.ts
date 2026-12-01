import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { FeedbackSoundPlayer } from '../../../src/renderer/audio/feedback-sound.js';

function harness(load = vi.fn(async () => new ArrayBuffer(8))) {
  const sources: Array<ReturnType<typeof createSource>> = [];
  const gains: Array<ReturnType<typeof createGain>> = [];
  const createSource = () => ({
    buffer: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    onended: null as (() => void) | null,
  });
  const createGain = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: {
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    },
  });
  const context = {
    currentTime: 1,
    destination: {},
    resume: vi.fn(async () => undefined),
    decodeAudioData: vi.fn(async () => ({}) as AudioBuffer),
    createBufferSource: () => {
      const source = createSource();
      sources.push(source);
      return source;
    },
    createGain: () => {
      const gain = createGain();
      gains.push(gain);
      return gain;
    },
  };
  const player = new FeedbackSoundPlayer(() => context as unknown as AudioContext, load);
  return { player, context, sources, gains, load };
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('任务声音', () => {
  it('三份产品资产与选定 V11 一致，格式、时长和资产清单对齐', () => {
    const soundDirectory = fileURLToPath(
      new URL('../../../src/renderer/audio/sounds/', import.meta.url),
    );
    const expected = {
      'ready-to-speak.wav': 'eea59e9984639eea8b5d4ec8a7d74ae7773f9a882b8c9263714c5ba8dcac6fda',
      'refinement-complete.wav': '4ccee21afc8e62d79ef71f28fb120db9e6bd11d09691589401c98783b8295272',
      'attention-required.wav': '6adb957e20979c302cccfb182e29d86784c8711d4baf5bd885178912560323b2',
    } as const;

    const manifest = JSON.parse(readFileSync(`${soundDirectory}/manifest.json`, 'utf8')) as {
      sounds: Record<string, { durationMs: number; sha256: string }>;
    };

    expect(Object.keys(manifest.sounds).sort()).toEqual(Object.keys(expected).sort());
    const durations = [180, 220, 470];
    for (const [fileName, digest] of Object.entries(expected)) {
      const bytes = readFileSync(`${soundDirectory}/${fileName}`);
      expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(bytes.subarray(8, 12).toString('ascii')).toBe('WAVE');
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
      expect(manifest.sounds[fileName]!.sha256).toBe(digest);
      expect(bytes.readUInt16LE(20)).toBe(1);
      expect(bytes.readUInt16LE(22)).toBe(2);
      expect(bytes.readUInt32LE(24)).toBe(48_000);
      expect(bytes.readUInt16LE(34)).toBe(16);
      const durationMs = bytes.readUInt32LE(40) / 4 / 48;
      expect(durationMs).toBe(durations.shift());
      expect(manifest.sounds[fileName]!.durationMs).toBe(durationMs);
    }
  });

  it('三种回执音由合成脚本确定性复现，时长与清单一致', async () => {
    const { synthesizeFeedbackSound, FEEDBACK_SOUND_DURATIONS } =
      await import('../../../scripts/synthesize-feedback-sounds.mjs');
    const soundDirectory = fileURLToPath(
      new URL('../../../src/renderer/audio/sounds/', import.meta.url),
    );
    const manifest = JSON.parse(readFileSync(`${soundDirectory}/manifest.json`, 'utf8')) as {
      sounds: Record<string, { durationMs: number }>;
    };
    for (const fileName of [
      'ready-to-speak.wav',
      'refinement-complete.wav',
      'attention-required.wav',
    ]) {
      const asset = readFileSync(`${soundDirectory}/${fileName}`);
      expect(Buffer.compare(synthesizeFeedbackSound(fileName), asset)).toBe(0);
      expect(FEEDBACK_SOUND_DURATIONS[fileName]).toBe(manifest.sounds[fileName]!.durationMs);
    }
  });

  it('采音 renderer 只把口述终稿标为 dictation，声音仍只由 Main 的非空终态派生', () => {
    const audio = readFileSync(
      fileURLToPath(new URL('../../../src/renderer/audio/main.ts', import.meta.url)),
      'utf8',
    );

    // The normal completion process and the submission of "empty final return to Main judgment" go through the same reporting process; there is no second purpose.
    expect(audio.match(/purpose: 'dictation'/gu)).toHaveLength(1);
    expect(audio).not.toContain("purpose: 'voice-edit'");
    expect(audio).not.toContain("purpose: 'discarded'");
  });

  it('只预加载三份资产，音频时钟调度 4ms 淡入与 8ms 交接', async () => {
    const h = harness();

    expect(h.load).toHaveBeenCalledTimes(3);
    h.player.play('ready-to-speak');
    await flush();

    expect(h.sources[0]!.start).toHaveBeenCalledWith(1);
    expect(h.gains[0]!.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 1.004);
    h.context.currentTime = 1.1;
    h.player.play('refinement-complete');
    await flush();

    expect(h.sources[0]!.stop).toHaveBeenCalledWith(1.108);
    expect(h.gains[0]!.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 1.108);
    expect(h.sources[1]!.start).toHaveBeenCalledWith(1.1);
    expect(h.load).toHaveBeenCalledTimes(3);
    h.sources[0]!.onended?.();

    expect(h.sources[0]!.disconnect).toHaveBeenCalledOnce();
    expect(h.gains[0]!.disconnect).toHaveBeenCalledOnce();
    h.player.play('attention-required');
    await flush();

    expect(h.sources[1]!.stop).toHaveBeenCalled();
  });

  it('淡入期间再切换，从当前增益连续淡出，同一声也可重播', async () => {
    const h = harness();
    h.player.play('ready-to-speak');
    await flush();
    h.context.currentTime = 1.002;
    h.player.play('ready-to-speak');
    await flush();

    expect(h.sources).toHaveLength(2);
    expect(h.gains[0]!.gain.cancelScheduledValues).toHaveBeenCalledWith(1.002);
    const level = h.gains[0]!.gain.setValueAtTime.mock.lastCall?.[0] as number;

    expect(level).toBeCloseTo(0.5);
  });

  it('资产加载乱序完成也只播放最新请求，不补播旧回执', async () => {
    let resolve!: (bytes: ArrayBuffer) => void;
    const slow = new Promise<ArrayBuffer>((done) => {
      resolve = done;
    });
    const load = vi.fn(async (url?: string) =>
      url?.includes('ready-to-speak') ? slow : new ArrayBuffer(8),
    );
    const h = harness(load);
    h.player.play('ready-to-speak');
    h.player.play('refinement-complete');
    await flush();

    expect(h.sources).toHaveLength(1);
    resolve(new ArrayBuffer(8));
    await flush();

    expect(h.sources).toHaveLength(1);
  });

  it('加载、解码或恢复失败不破坏任务，后续声音仍可播放', async () => {
    const h = harness(
      vi.fn().mockRejectedValueOnce(new Error('missing')).mockResolvedValue(new ArrayBuffer(8)),
    );
    h.context.decodeAudioData.mockRejectedValueOnce(new Error('decode'));
    h.player.play('ready-to-speak');
    await flush();
    h.player.play('refinement-complete');
    await flush();

    expect(h.sources).toHaveLength(0);
    h.context.resume.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
    h.player.play('attention-required');
    await flush();

    expect(h.sources).toHaveLength(0);
    h.player.play('attention-required');
    await flush();

    expect(h.sources).toHaveLength(1);
  });
});
