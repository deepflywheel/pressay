import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDirectFileSpeechFromEnv, SpeechFileError } from '@deepflywheel/speech/file-server';
import { transcribeFileWithGrant } from '@deepflywheel/speech/file-client-node';
import { readServerEnvironment } from '../src/config/environment-names.js';

/** Native synthesized voice directly transmitted to ElevenLabs; no user recordings used, no pass through Pressay Server. */
async function main(): Promise<void> {
  if (
    process.env['NODE_ENV'] !== 'development' ||
    process.env['DF_PRESSAY_SPEECH_FILES_PROBE'] !== '1'
  ) {
    throw new Error('probe_development_opt_in_required');
  }
  if (process.argv.length !== 3 || process.argv[2] !== 'elevenlabs')
    throw new Error('probe_usage_elevenlabs');
  if (process.platform !== 'darwin') throw new Error('probe_requires_macos_say_and_ffmpeg');
  const runtime = getDirectFileSpeechFromEnv({ env: readServerEnvironment() });
  if (runtime.provider !== 'elevenlabs') throw new Error('probe_pressay_region_mismatch');
  const folder = await mkdtemp(join(tmpdir(), 'pressay-file-probe-'));
  try {
    const aiff = join(folder, 'synthetic.aiff');
    const ogg = join(folder, 'synthetic.ogg');
    execFileSync('say', ['-o', aiff, 'Pressay file recovery test. Hello world.'], {
      stdio: 'ignore',
      timeout: 30000,
    });
    execFileSync(
      'ffmpeg',
      [
        '-nostdin',
        '-y',
        '-i',
        aiff,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'libopus',
        '-b:a',
        '32k',
        '-vbr',
        'on',
        '-frame_duration',
        '20',
        ogg,
      ],
      { stdio: 'ignore', timeout: 30000 },
    );
    const audio = await readFile(ogg);
    if (audio.length > 2_000_000) throw new Error('probe_generated_audio_too_large');
    const grant = await runtime.issueGrant();
    const started = Date.now();
    const result = await transcribeFileWithGrant({
      grant,
      audio,
      languageHints: ['en'],
      context: { terms: ['Pressay'] },
    });
    if (!result.text.trim()) throw new Error('probe_transcript_empty');
    console.log(
      JSON.stringify({
        provider: 'elevenlabs',
        model: grant.model,
        status: 'succeeded',
        elapsedMs: Date.now() - started,
        textCharacters: result.text.length,
        usage: result.usage,
      }),
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
main().catch((error: unknown) => {
  const code =
    error instanceof SpeechFileError
      ? error.code
      : error instanceof Error && /^probe_[a-z_]+$/.test(error.message)
        ? error.message
        : 'probe_failed';
  console.error(JSON.stringify({ error: code }));
  process.exitCode = 1;
});
