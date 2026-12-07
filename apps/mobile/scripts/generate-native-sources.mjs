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
    targets.push(
      ['ios/Shared/PressayRunPhase.generated.swift', nativeRunPhase.swift],
      [`${kotlin}/PressayRunPhase.generated.kt`, nativeRunPhase.kotlin],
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
