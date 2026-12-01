import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RUN_PHASE_TRANSITIONS,
  RUN_PHASES,
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_URGENT_COUNTDOWN_MS,
  SPEECH_FLOW_WARNING_AT_MS,
} from '@pressay/contracts';

const swiftSource = new URL('../../ios/Shared/PressayRunPhase.generated.swift', import.meta.url);
const kotlinSource = new URL(
  '../../android/app/src/main/java/com/deepflywheel/pressay/PressayRunPhase.generated.kt',
  import.meta.url,
);

describe('生成的原生副本与 TypeScript 同源', () => {
  it('已提交的原生常量与生成器完全一致', () => {
    const generator = fileURLToPath(
      new URL('../../scripts/generate-native-sources.mjs', import.meta.url),
    );
    execFileSync(process.execPath, [generator, '--check']);
  });

  it('Swift 枚举 case 与 RUN_PHASES 逐项一致', () => {
    const swift = readFileSync(swiftSource, 'utf8');
    const cases = [...swift.matchAll(/^ {2}case ([a-z]+)$/gm)].map((match) => match[1]);

    expect(cases).toEqual([...RUN_PHASES]);
  });

  it('Kotlin 枚举常量与线上取值与 RUN_PHASES 逐项一致', () => {
    const kotlin = readFileSync(kotlinSource, 'utf8');
    const entries = [...kotlin.matchAll(/^ {2}([A-Z]+)\("([a-z]+)"\),$/gm)];

    expect(entries.map((match) => match[2])).toEqual([...RUN_PHASES]);
    for (const [, constant, wireValue] of entries) expect(constant).toBe(wireValue.toUpperCase());
  });

  it('两份原生副本的迁移表与 TypeScript 一致', () => {
    const swift = readFileSync(swiftSource, 'utf8');
    const kotlin = readFileSync(kotlinSource, 'utf8');
    for (const phase of RUN_PHASES) {
      const expected = [...RUN_PHASE_TRANSITIONS[phase]];
      const swiftLine = swift.split('\n').find((line) => line.includes(`case .${phase}: return [`));
      expect(swiftLine, `Swift 缺少 ${phase} 的迁移`).toBeDefined();
      expect(
        [...(swiftLine ?? '').matchAll(/\.([a-z]+)(?=[,\]])/g)].map((match) => match[1]),
      ).toEqual(expected);
      const kotlinLine = kotlin
        .split('\n')
        .find((line) => line.trimStart().startsWith(`${phase.toUpperCase()} -> next in setOf(`));
      expect(kotlinLine, `Kotlin 缺少 ${phase} 的迁移`).toBeDefined();
      expect(
        ((kotlinLine ?? '').match(/setOf\(([^)]*)\)/)?.[1] ?? '')
          .split(',')
          .map((value) => value.trim().toLowerCase()),
      ).toEqual(expected);
    }
  });

  it('08:00 / 08:50 / 09:00 与 Swift、Kotlin 一致', () => {
    expect(SPEECH_FLOW_MAX_RUN_MS).toBe(540_000);
    expect(SPEECH_FLOW_WARNING_AT_MS).toBe(480_000);
    expect(SPEECH_FLOW_URGENT_COUNTDOWN_MS).toBe(10_000);
    const swift = readFileSync(swiftSource, 'utf8');
    const kotlin = readFileSync(kotlinSource, 'utf8');

    expect(swift).toContain(`warningAtMs: Int64 = ${SPEECH_FLOW_WARNING_AT_MS}`);
    expect(swift).toContain(`urgentCountdownMs: Int64 = ${SPEECH_FLOW_URGENT_COUNTDOWN_MS}`);
    expect(swift).toContain(`maxRunMs: Int64 = ${SPEECH_FLOW_MAX_RUN_MS}`);
    expect(kotlin).toContain(`WARNING_AT_MS = ${SPEECH_FLOW_WARNING_AT_MS}L`);
    expect(kotlin).toContain(`URGENT_COUNTDOWN_MS = ${SPEECH_FLOW_URGENT_COUNTDOWN_MS}L`);
    expect(kotlin).toContain(`MAX_RUN_MS = ${SPEECH_FLOW_MAX_RUN_MS}L`);
  });
});
