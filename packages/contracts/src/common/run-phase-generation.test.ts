import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

const generator = fileURLToPath(new URL('../../scripts/generate-run-phase.mjs', import.meta.url));

describe('录音相位和时长生成器', () => {
  it('已提交的 TypeScript 常量与生成器完全一致', () => {
    execFileSync(process.execPath, [generator, '--check']);
  });

  it.each([120_000, 600_000])(
    '[pressay-rf-2026-10-25-9] 只调整时长为 %i ms 即同步四种语言的录音上限',
    async (maxRunMs) => {
      const temporary = mkdtempSync(path.join(tmpdir(), 'pressay-recording-limits-'));
      const scriptPath = path.join(temporary, 'scripts/generate-run-phase.mjs');
      const output = path.join(temporary, 'src/common/run-phase.generated.ts');
      try {
        for (const file of [scriptPath, output]) mkdirSync(path.dirname(file), { recursive: true });
        const script = readFileSync(generator, 'utf8');

        expect(script).toMatch(/const MAX_RUN_MS = [^;]+;/u);
        writeFileSync(
          scriptPath,
          script.replace(/const MAX_RUN_MS = [^;]+;/u, `const MAX_RUN_MS = ${maxRunMs};`),
        );
        execFileSync(process.execPath, [scriptPath]);
        const {
          nativeRunPhase: { swift, kotlin, c },
        } = await import(/* @vite-ignore */ pathToFileURL(scriptPath).href);
        const typescript = readFileSync(output, 'utf8');
        const samples = (maxRunMs / 1_000) * 16_000;
        const decodedSamples = (maxRunMs / 1_000) * 48_000;
        const audioBytes = samples * 2 + 44;

        expect(typescript).toContain(`SPEECH_FLOW_MAX_RUN_MS = ${maxRunMs};`);
        expect(typescript).toContain(`SPEECH_FLOW_WARNING_AT_MS = ${maxRunMs - 60_000};`);
        expect(typescript).toContain(`SPEECH_RECORDING_MAX_SAMPLES = ${samples};`);
        expect(typescript).toContain(`SPEECH_RECORDING_MAX_PCM_BYTES = ${samples * 2};`);
        expect(typescript).toContain(`SPEECH_RECORDING_MAX_AUDIO_BYTES = ${audioBytes};`);
        expect(swift).toContain(`maxRunMs: Int64 = ${maxRunMs}`);
        expect(swift).toContain(`maxSamples: Int = ${samples}`);
        expect(swift).toContain(`maxDecodedSamples: Int = ${decodedSamples}`);
        expect(swift).toContain(`maxAudioBytes: Int = ${audioBytes}`);
        expect(kotlin).toContain(`MAX_RUN_MS = ${maxRunMs}L`);
        expect(kotlin).toContain(`MAX_SAMPLES = ${samples}L`);
        expect(kotlin).toContain(`MAX_AUDIO_BYTES = ${audioBytes}L`);
        expect(c).toContain(`#define PRESSAY_RECORDING_MAX_DECODED_SAMPLES ${decodedSamples}`);
        expect(c).toContain(`#define PRESSAY_RECORDING_MAX_AUDIO_BYTES ${audioBytes}`);
        execFileSync(process.execPath, [scriptPath, '--check']);
        writeFileSync(output, 'stale');

        expect(() =>
          execFileSync(process.execPath, [scriptPath, '--check'], { stdio: 'pipe' }),
        ).toThrow();
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    },
  );
});
