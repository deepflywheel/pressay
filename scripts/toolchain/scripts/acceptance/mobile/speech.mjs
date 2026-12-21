/**
 * Offline speech corpus for the mobile acceptance hosts: text rendered with a system voice, and
 * silence, both as 16 kHz mono 16-bit WAV files. Nothing is played.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function pcmHeader(bytes) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);
  return header;
}

export function createCorpus({ directory, voice }) {
  mkdirSync(directory, { recursive: true });
  const corpus = directory;
  return {
    /** Renders text offline with a system voice as 16 kHz mono 16-bit; nothing is played. */
    render(text) {
      const name = createHash('sha256').update(`${voice}|${text}`).digest('hex').slice(0, 16);
      const file = path.join(corpus, `${name}.wav`);
      if (!existsSync(file)) {
        const rendered =
          process.platform === 'darwin'
            ? spawnSync('say', ['-v', voice, '-o', file, '--data-format=LEI16@16000', text])
            : spawnSync(
                'powershell',
                [
                  '-NoProfile',
                  '-Command',
                  'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SelectVoice($env:ACCEPTANCE_VOICE); $f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono); $s.SetOutputToWaveFile($env:ACCEPTANCE_FILE, $f); $s.Speak([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:ACCEPTANCE_TEXT))); $s.Dispose()',
                ],
                {
                  env: {
                    ...process.env,
                    ACCEPTANCE_VOICE: voice,
                    ACCEPTANCE_FILE: file,
                    ACCEPTANCE_TEXT: Buffer.from(text, 'utf8').toString('base64'),
                  },
                },
              );
        if (rendered.status !== 0 || !existsSync(file)) {
          throw new Error(`speech rendering failed: ${String(rendered.stderr)}`);
        }
      }
      return { file, seconds: (statSync(file).size - 44) / 32_000 };
    },
    silence(seconds) {
      const file = path.join(corpus, `silence-${seconds}.wav`);
      if (!existsSync(file)) {
        const bytes = Math.round(seconds * 16_000) * 2;
        writeFileSync(file, Buffer.concat([pcmHeader(bytes), Buffer.alloc(bytes)]));
      }
      return { file, seconds };
    },
  };
}
