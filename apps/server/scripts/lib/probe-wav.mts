import { readFileSync } from 'node:fs';

export function readPcmWav(
  filePath: string,
  sampleRateHz = 16000,
): { pcm: Uint8Array; durationMs: number } {
  const wav = readFileSync(filePath);
  if (
    wav.length < 12 ||
    wav.toString('ascii', 0, 4) !== 'RIFF' ||
    wav.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('探针只接受 PCM WAV 文件');
  }
  let offset = 12;
  let format:
    | { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number }
    | undefined;
  let pcm: Uint8Array | undefined;
  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (body + size > wav.length) throw new Error(`WAV chunk ${id} 越界`);
    if (id === 'fmt ' && size >= 16) {
      format = {
        audioFormat: wav.readUInt16LE(body),
        channels: wav.readUInt16LE(body + 2),
        sampleRate: wav.readUInt32LE(body + 4),
        bitsPerSample: wav.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      pcm = new Uint8Array(wav.subarray(body, body + size));
    }
    offset = body + size + (size % 2);
  }
  if (!format || !pcm) throw new Error('WAV 缺少 fmt 或 data chunk');
  if (
    format.audioFormat !== 1 ||
    format.channels !== 1 ||
    format.sampleRate !== sampleRateHz ||
    format.bitsPerSample !== 16
  ) {
    throw new Error(`WAV 必须是 ${sampleRateHz}Hz mono PCM16`);
  }
  if (!pcm.length || pcm.length % 2) throw new Error('Invalid PCM16 payload');
  return {
    pcm,
    durationMs: Math.round((pcm.byteLength / 2 / sampleRateHz) * 1_000),
  };
}
