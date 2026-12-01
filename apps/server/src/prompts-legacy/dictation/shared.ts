// Old version limited and shared with complete context for language rules and interface materials rendering.

import { readFileSync } from 'node:fs';
import {
  LANGUAGE_NAMES,
  type DictationContext,
  type DisplayLocale,
  type VocabularyTerm,
} from '@pressay/contracts';
import { PROMPT_RENDERING, renderSections } from '../prompt-render.js';

// The old version of Prompt had a ternary output rule, which only applied to shared draft rules.
export const dictationPromptText = readFileSync(
  new URL('../../prompts/dictation.md', import.meta.url),
  'utf8',
).split('\n## 分段输出\n', 1)[0]!;

export interface LegacyDictationPromptOptions {
  readonly outputLanguage: string;
  readonly displayLocale?: DisplayLocale | undefined;
  readonly vocabulary: readonly VocabularyTerm[];
}

export const legacyUserSections = {
  rawHistoryTitle: 'RAW_HISTORY（已接受、只追加）',
  formattedSnapshotTitle: 'FORMATTED_SNAPSHOT（可修订的中间草稿与定位坐标）',
  newRawTitle: 'NEW_RAW（本轮新增稳定转录）',
  tailWindowTitle: 'TAIL_WINDOW（当前草稿末尾片段）',
  patchRejectionTitle: '上一批 Patch 的机械拒绝原因',
} as const;

const outputLanguageRules = {
  autoPrimary: '输出语言与说话人使用的语言保持一致；说话中混用多种语言时，以占比最高的那种为准。',
  autoChineseScript: {
    'zh-CN':
      '中文片段使用简体中文，即使原始转录使用繁体；这只是中文字形偏好，不得把其他语言翻译成中文，也不得改变非中文片段的文字系统。',
    'zh-TW':
      '中文片段使用繁體中文，即使原始转录使用简体；这只是中文字形偏好，不得把其他语言翻译成中文，也不得改变非中文片段的文字系统。',
  },
  fallbackPrefix: '始终使用 ',
  fallbackSuffix: ' 输出。',
  instructions: {
    zh: '始终使用简体中文输出。',
    'zh-CN': '始终使用简体中文输出。',
    'zh-HK': '一律以繁體中文輸出。',
    'zh-TW': '一律以繁體中文輸出。',
    en: 'Always write the output in English.',
    'en-US': 'Always write the output in English.',
    ja: '常に日本語で出力してください。',
    ko: '항상 한국어로 출력하세요.',
    es: 'Escribe siempre la salida en español.',
    fr: 'Rédige toujours la sortie en français.',
    de: 'Gib die Ausgabe immer auf Deutsch aus.',
    pt: 'Escreva sempre a saída em português.',
  },
  explicitTranslation:
    '本次是翻译成稿任务，不是原语言整理。先忠实理解口述，再把全部正文写成目标语言；即使 NEW_RAW 全是另一种语言，也必须翻译。前文示例只说明整理和 Patch 操作，不代表本次输出语言。Patch 的定位锚点保持快照原文，content 必须是目标语言正文；保留事实、数字、语气及专名，不输出原语言复述、翻译说明或对照。',
} as const;

// The target language is specified using the Chinese name and the language self-reference for easy distinction from regional writing styles.
function languageDisplayName(code: string): string {
  const names = LANGUAGE_NAMES[code as keyof typeof LANGUAGE_NAMES] as
    | { readonly native: string; readonly 'zh-CN': string }
    | undefined;
  if (!names) return code;
  return names.native === names['zh-CN'] ? names.native : `${names['zh-CN']}（${names.native}）`;
}

// Automatically dictate the retained speaking language. Explicit translation follows the old version of the Patch protocol.
export function outputLanguageInstruction(
  outputLanguage: string,
  displayLocale?: DisplayLocale,
): string {
  const spec = outputLanguageRules;
  if (outputLanguage === 'auto') {
    return [
      spec.autoPrimary,
      displayLocale === 'zh-CN' || displayLocale === 'zh-TW'
        ? spec.autoChineseScript[displayLocale]
        : '',
    ]
      .filter(Boolean)
      .join(PROMPT_RENDERING.bodySeparator);
  }
  // Specify the commonly used languages and their simplified or traditional Chinese names. For other languages, refer to the catalog for names.
  const instruction = spec.instructions[outputLanguage as keyof typeof spec.instructions];
  return [
    spec.explicitTranslation,
    instruction ??
      `${spec.fallbackPrefix}${languageDisplayName(outputLanguage)}${spec.fallbackSuffix}`,
  ].join(PROMPT_RENDERING.bodySeparator);
}

// Separate packaging of interface elements, preserving the original text and handling characters that may conflict with fences.
export function dictationContextMessage(context?: DictationContext): string[] {
  if (!context) return [];
  return [
    renderSections([
      {
        title: 'DICTATION_CONTEXT',
        body: JSON.stringify(context),
        literal: true,
      },
    ]),
  ];
}
