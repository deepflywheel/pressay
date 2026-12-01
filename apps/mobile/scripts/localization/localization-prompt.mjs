import { readFileSync } from 'node:fs';

export const localizationPromptSpec = Object.freeze(
  JSON.parse(readFileSync(new URL('./localization-prompt.json', import.meta.url), 'utf8')),
);

export function buildLocalizationMessages(batch) {
  if (localizationPromptSpec.userPayload !== 'JSON.stringify(batch)') {
    throw new Error(`不支持的本地化 user prompt：${String(localizationPromptSpec.userPayload)}`);
  }
  return [
    { role: 'system', content: localizationPromptSpec.system },
    { role: 'user', content: JSON.stringify(batch) },
  ];
}
