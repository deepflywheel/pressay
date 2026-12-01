import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { DICTATION_QUALITY_CASES } from './prompt-test/quality-cases.mjs';
import { buildLongDictationCorpus } from './long-dictation-corpus.mjs';

const outputDirectory = path.resolve(process.cwd(), '../../artifacts/qa/audio');
const temporaryDirectory = path.join(outputDirectory, '.source');
mkdirSync(temporaryDirectory, { recursive: true });
const manifest: Array<Record<string, unknown>> = [];

function run(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} 失败：${result.stderr || result.stdout}`);
}

function duration(file: string): number {
  const result = spawnSync(
    '/opt/homebrew/bin/ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`ffprobe 失败：${result.stderr}`);
  return Number.parseFloat(result.stdout.trim());
}

function synthesize(name: string, text: string, targetSeconds?: number): void {
  const aiff = path.join(temporaryDirectory, `${name}.aiff`);
  const wav = path.join(outputDirectory, `${name}.wav`);
  run('/usr/bin/say', ['-v', 'Tingting', '-r', '205', '-o', aiff, text]);
  const sourceSeconds = duration(aiff);
  const filters: string[] = [];
  if (targetSeconds) {
    const tempo = sourceSeconds / targetSeconds;
    if (tempo < 0.5 || tempo > 2) throw new Error(`${name} 需要的 atempo=${tempo.toFixed(3)} 超界`);
    filters.push(`atempo=${tempo.toFixed(8)}`);
  }
  run('/opt/homebrew/bin/ffmpeg', [
    '-y',
    '-v',
    'error',
    '-i',
    aiff,
    ...(filters.length ? ['-filter:a', filters.join(',')] : []),
    '-ar',
    '16000',
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    wav,
  ]);
  manifest.push({
    name,
    path: wav,
    text,
    durationSeconds: duration(wav),
    targetSeconds: targetSeconds ?? null,
  });
  console.log(`${name}: ${duration(wav).toFixed(2)}s`);
}

for (const [index, item] of DICTATION_QUALITY_CASES.entries()) {
  const source = (item.initialDraft?.rawHistory ?? '') + item.deltas.join('。');
  synthesize(`case-${String(index + 1).padStart(2, '0')}-${item.capability}`, source);
}
synthesize(
  'short-combined',
  DICTATION_QUALITY_CASES.slice(0, 6)
    .map((item) => item.deltas.join('。'))
    .join('。停顿。'),
);
for (const minutes of [10, 20] as const) {
  const corpus = buildLongDictationCorpus(minutes);
  synthesize(`long-${minutes}m`, corpus.spokenText, minutes * 60);
}
writeFileSync(
  path.join(outputDirectory, 'manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
rmSync(temporaryDirectory, { recursive: true, force: true });
console.log(`manifest: ${path.join(outputDirectory, 'manifest.json')}`);
