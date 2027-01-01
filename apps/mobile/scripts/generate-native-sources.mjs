import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeRunPhase } from '../../../packages/contracts/scripts/generate-run-phase.mjs';
import { nativeErrorAction } from '../../../packages/contracts/scripts/generate-error-action.mjs';

export async function generateNativeSources({ check = false, scope = 'all' } = {}) {
  const android = 'android/app/src/main';
  const kotlin = `${android}/java/com/deepflywheel/pressay`;
  // HarmonyOS ArkTS layer (IME, recorder, native modules); see docs/mobile-platforms.md.
  const arkts = 'harmony/entry/src/main/ets/generated';
  const targets = [];

  if (scope !== 'non-colors') {
    const { buildAndroidColorResources, buildNativeColorsKotlin, buildNativeColorsSwift } =
      await import('./render-native-colors.mts');
    targets.push(
      ['ios/PressayKeyboard/PressayDesignColors.generated.swift', buildNativeColorsSwift()],
      [`${kotlin}/PressayDesignColors.generated.kt`, buildNativeColorsKotlin()],
      [`${android}/res/values/pressay_design_colors.xml`, buildAndroidColorResources('light')],
      [`${android}/res/values-night/pressay_design_colors.xml`, buildAndroidColorResources('dark')],
    );
  }

  if (scope !== 'colors') {
    // Legacy rows compete for an id before the RN reader runs. Project its accepted statuses
    // and exact UTC calendar grammar to all native readers, including leap years.
    const { CLIENT_EVENT_FAILURE_REASON_SCHEMA, DICTIONARY_INJECTION_LIMIT } =
      await import('@pressay/contracts');
    targets.push([
      `${arkts}/PressayDictionary.generated.ts`,
      `// Generated from the dictionary contract.\nexport const DICTIONARY_INJECTION_LIMIT = ${DICTIONARY_INJECTION_LIMIT};\n`,
    ]);
    const reasons = CLIENT_EVENT_FAILURE_REASON_SCHEMA.options;
    const swiftReasons = reasons.map((reason) => `  "${reason}",`).join('\n');
    const kotlinReasons = reasons
      .map((reason) => `  ${reason.toUpperCase()}("${reason}"),`)
      .join('\n');
    targets.push([
      `${arkts}/PressayRunFailure.generated.ts`,
      `// Generated from CLIENT_EVENT_FAILURE_REASON_SCHEMA.\nexport const RUN_FAILURE_REASONS = [\n${reasons.map((reason) => `  '${reason}',`).join('\n')}\n] as const;\n`,
    ]);
    const { HISTORY_ENTRY_SCHEMA } = await import('@pressay/local-storage');
    const statuses = HISTORY_ENTRY_SCHEMA.shape.status.options
      .map((status) => JSON.stringify(status))
      .join(', ');
    const date = HISTORY_ENTRY_SCHEMA.shape.createdAt.toJSONSchema().pattern;
    if (typeof date !== 'string') throw new Error('Missing history timestamp pattern');
    const pattern = JSON.stringify(date.replaceAll('\\d', '[0-9]'));
    // Verify the read view (including future fields) before either mobile importer unlinks a source.
    const verifyImport = (
      await readFile(new URL('history-import-check.sql', import.meta.url), 'utf8')
    )
      .trim()
      .replaceAll('\r\n', '\n')
      .split('\n')
      .map((line) => '    ' + line)
      .join('\n');
    const header =
      '// Generated from @pressay/local-storage by scripts/generate-native-sources.mjs.';
    targets.push(
      [
        'ios/Shared/PressayHistoryFormat.generated.swift',
        `${header}
import Foundation

enum PressayHistoryFormat {
  static let statuses: Set<String> = [${statuses}]
  static let date = try? NSRegularExpression(pattern: ${pattern})
  static let verifyImport = """
${verifyImport}
    """
}
`,
      ],
      [
        `${kotlin}/PressayHistoryFormat.generated.kt`,
        `${header}
package com.deepflywheel.pressay

internal object PressayHistoryFormat {
  val statuses = setOf(${statuses})
  val date = Regex(${pattern})
  const val verifyImport = """
${verifyImport}
    """
}
`,
      ],
      [
        `${arkts}/PressayHistoryFormat.generated.ts`,
        `${header}
export const HISTORY_STATUSES: string[] = [${statuses.replaceAll('"', "'")}];
export const HISTORY_DATE = new RegExp(
  '${pattern.slice(1, -1)}',
);
`,
      ],
      [
        'ios/Shared/PressayRunPhase.generated.swift',
        `${nativeRunPhase.swift}
let pressayRunFailureReasons: Set<String> = [
${swiftReasons}
]
`,
      ],
      [`${kotlin}/PressayRunPhase.generated.kt`, nativeRunPhase.kotlin],
      [
        `${kotlin}/PressayRunFailure.generated.kt`,
        `// Generated from CLIENT_EVENT_FAILURE_REASON_SCHEMA.
package com.deepflywheel.pressay

enum class PressayRunFailure(val wireValue: String) {
${kotlinReasons}
}
`,
      ],
      ['audio/codec/recording-limits.generated.h', nativeRunPhase.c],
      ['ios/Shared/PressayClientAction.generated.swift', nativeErrorAction.swift],
      [`${kotlin}/PressayClientAction.generated.kt`, nativeErrorAction.kotlin],
      [`${arkts}/PressayRunPhase.generated.ts`, nativeRunPhase.arkts],
      [`${arkts}/PressayClientAction.generated.ts`, nativeErrorAction.arkts],
    );
  }

  for (const [relative, source] of targets) {
    const target = new URL(`../${relative}`, import.meta.url);
    const current = await readFile(target, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (current === source) continue;
    if (check) throw new Error(`移动端生成文件已过期，请运行 generate:native-sources：${relative}`);
    await writeFile(target, source);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options = new Set(args);
  if (
    options.size !== args.length ||
    args.some((arg) => arg !== '--check' && arg !== '--skip-colors')
  ) {
    throw new Error('只接受 --check 和 --skip-colors');
  }
  await generateNativeSources({
    check: options.has('--check'),
    scope: options.has('--skip-colors') ? 'non-colors' : 'all',
  });
}
