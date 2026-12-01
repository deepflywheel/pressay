import { execFileSync } from 'node:child_process';
import { connectSpeechStreamWithGrantOnNode } from '@deepflywheel/speech/client-node';
import { issuePressaySpeechGrant } from '../src/integrations/asr/client-grant.js';
import { assertProbeEncoderAvailable, createProbeEncoder } from './lib/opus-probe.mjs';

/** Development environment upstream probe: The product issues a grant, and after encoding with FFmpeg/libopus, it is directly connected to the network, prohibiting PCM from going out of the network. */
const filePath = process.argv[2];
if (!filePath)
  throw new Error(
    '用法：tsx scripts/asr-probe.mts <音频文件> [--provider soniox|bailian] [--languages zh,en] [--expect-language zh]',
  );
const provider = argumentValue('--provider') ?? 'soniox';
if (!['soniox', 'bailian'].includes(provider)) throw new Error('未知实时 ASR 供应商');
const languages = (argumentValue('--languages') ?? 'zh,en').split(',').filter(Boolean);
const expectedLanguage = argumentValue('--expect-language');
assertProbeEncoderAvailable();
const pcm = execFileSync(
  'ffmpeg',
  [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    filePath,
    '-f',
    's16le',
    '-ar',
    '16000',
    '-ac',
    '1',
    'pipe:1',
  ],
  { maxBuffer: 10_000_000 },
);
if (!pcm.length) throw new Error('探针音频为空');
const grant = await issuePressaySpeechGrant({
  candidates: [provider],
  clientReference: 'manual-asr-probe',
});
let transcript = '',
  language: string | undefined,
  failure: Error | undefined,
  firstTextMs = 0;
const startedAt = performance.now();
const stream = connectSpeechStreamWithGrantOnNode({
  grant,
  sampleRateHz: 16000,
  languageHints: languages,
  handlers: {
    onPartial: (event) => {
      if (!firstTextMs && event.text) firstTextMs = performance.now() - startedAt;
    },
    onFinal: (event) => {
      transcript += event.text;
      language = event.language ?? language;
    },
    onError: (error) => {
      failure = error;
    },
  },
});
const encoder = createProbeEncoder(stream, 16000);
try {
  await stream.ready;
  await encoder.write(Buffer.alloc(6400));
  const playbackAt = performance.now();
  for (let offset = 0; offset < pcm.length; offset += 640) {
    await encoder.write(pcm.subarray(offset, offset + 640));
    const remaining = playbackAt + Math.min(offset + 640, pcm.length) / 32 - performance.now();
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  }
  await encoder.write(Buffer.alloc(6400));
  await encoder.finish();
  const finishAt = performance.now();
  const result = await stream.finish(15000);
  if (failure) throw failure;
  if (result !== 'finalized' || !transcript.trim()) throw new Error(`ASR 未完成：${result}`);
  if (expectedLanguage && language !== expectedLanguage)
    throw new Error(`语言不符：${language ?? '未知'}`);
  console.log(
    JSON.stringify(
      {
        provider,
        format: 'ogg_opus',
        transcript,
        language,
        inputDurationMs: pcm.length / 32,
        firstTextMs: Math.round(firstTextMs),
        finishMs: Math.round(performance.now() - finishAt),
        result,
      },
      null,
      2,
    ),
  );
} finally {
  encoder.abort();
  stream.abort();
}

function argumentValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
