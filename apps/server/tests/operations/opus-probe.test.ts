import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { inspectOggOpus } from '@deepflywheel/speech/file-client-node';
import { assertProbeEncoderAvailable, createProbeEncoder } from '../../scripts/lib/opus-probe.mjs';

describe('真实探针编码出口', () => {
  it('FFmpeg 连续编码完整输入，累计时长不按压缩字节推导', async () => {
    assertProbeEncoderAvailable();
    const chunks: Buffer[] = [],
      times: number[] = [];
    const stream = {
      ready: Promise.resolve(),
      supportsAudioProgress: true,
      abort: vi.fn(),
      finish: vi.fn(),
      sendAudio: vi.fn((chunk: Uint8Array, ms?: number) => {
        chunks.push(Buffer.from(chunk));
        times.push(ms!);
        return true;
      }),
    };
    const encoder = createProbeEncoder(stream, 16000);
    try {
      for (let i = 0; i < 50; i++) await encoder.write(Buffer.alloc(640));
      await encoder.write(Buffer.alloc(14));
      await encoder.finish();
      const ogg = Buffer.concat(chunks);

      expect(inspectOggOpus(ogg)).toMatchObject({ sealed: true, durationSamples48k: 16007 * 3 });
      expect(times.at(-1)).toBe(1000.4375);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(ogg.toString('latin1').split('OpusHead')).toHaveLength(2);
      const decoded = execFileSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          'pipe:0',
          '-f',
          's16le',
          '-ar',
          '16000',
          'pipe:1',
        ],
        { input: ogg },
      );

      expect(decoded.length).toBe(16007 * 2);
    } finally {
      encoder.abort();
    }
  });
  it('供应商拒收时编码器失败，不宣称完成', async () => {
    const stream = {
      ready: Promise.resolve(),
      supportsAudioProgress: false,
      sendAudio: () => false,
      abort: vi.fn(),
      finish: vi.fn(),
    };
    const encoder = createProbeEncoder(stream, 16000);
    try {
      await encoder.write(Buffer.alloc(640));

      await expect(encoder.finish()).rejects.toThrow('audio_encoding_failed');
    } finally {
      encoder.abort();
    }
  });
});
