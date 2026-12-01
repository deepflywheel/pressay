import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import type { SpeechStream } from '@deepflywheel/speech/client-node';

export function assertProbeEncoderAvailable(): void {
  try {
    const encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (!/\blibopus\b/.test(encoders)) throw new Error('encoder missing');
  } catch {
    throw new Error('audio_encoding_failed');
  }
}

/** The probe maintains a continuous Ogg stream locally using FFmpeg/libopus, with the audio being sent directly from stdout to the vendor. */
export function createProbeEncoder(stream: SpeechStream, sampleRateHz: number) {
  const child = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      's16le',
      '-ar',
      String(sampleRateHz),
      '-ac',
      '1',
      '-i',
      'pipe:0',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      '-vbr',
      'on',
      '-frame_duration',
      '20',
      '-page_duration',
      '20000',
      '-flush_packets',
      '1',
      '-f',
      'ogg',
      'pipe:1',
    ],
    { stdio: ['pipe', 'pipe', 'ignore'] },
  );
  let pcmBytes = 0;
  let outputBytes = 0;
  let failed = false;
  let finished = false;
  const completion = new Promise<void>((resolve, reject) => {
    child.on('error', () => {
      failed = true;
      reject(new Error('audio_encoding_failed'));
    });
    child.stdin.on('error', () => {
      failed = true;
      child.kill();
    });
    child.stdout.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (!stream.sendAudio(chunk, (pcmBytes * 1_000) / (2 * sampleRateHz))) {
        failed = true;
        child.kill();
      }
    });
    child.on('close', (code) => {
      if (code === 0 && finished && outputBytes > 0 && !failed) resolve();
      else reject(new Error('audio_encoding_failed'));
    });
  });
  void completion.catch(() => {});
  return {
    async write(pcm: Uint8Array) {
      if (failed || finished) throw new Error('audio_encoding_failed');
      pcmBytes += pcm.length;
      if (!child.stdin.write(pcm))
        await Promise.race([
          once(child.stdin, 'drain'),
          completion.then(() => {
            throw new Error('audio_encoding_failed');
          }),
        ]);
      if (failed) throw new Error('audio_encoding_failed');
    },
    async finish() {
      finished = true;
      child.stdin.end();
      await completion;
    },
    abort() {
      child.stdin.destroy();
      if (child.exitCode === null) child.kill();
    },
  };
}
