import { TRANSLATION_LANGUAGE_NAMES } from './translation-language-names.localized';

/**
 * Leave the native language names as they are, without translating them into the interface language, and use the same notation as for the desktop translation target.
 * The code not listed in the table is returned to the main language, and then back to the code itself.
 */
export function translationLanguageName(code: string): string {
  return (
    TRANSLATION_LANGUAGE_NAMES[code] ?? TRANSLATION_LANGUAGE_NAMES[code.split('-')[0] ?? ''] ?? code
  );
}

const NBSP = String.fromCharCode(0x00a0);
const WORD_JOINER = String.fromCharCode(0x2060);
/** Chinese characters, kana, Hangeul, and full-width punctuation: These characters can be separated by line breaks by default. */
const BREAKS_ANYWHERE = /[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/u;

function unbreakable(text: string): string {
  const chars = [...text.replaceAll(' ', NBSP)];
  return chars
    .map((char, index) => {
      const next = chars[index + 1];
      return next !== undefined && (BREAKS_ANYWHERE.test(char) || BREAKS_ANYWHERE.test(next))
        ? char + WORD_JOINER
        : char;
    })
    .join('');
}

/**
 * Choose the writing style in the multi-language block: When three blocks are placed side by side, long names with regions cannot fit on one line.
 * Explicitly wrap lines before regional brackets ("English / (United States)","Simplified Chinese / (Mainland China)"), no further breaks allowed within the two lines.
 * Just line breaks aren't enough: Android will abruptly break the text in the middle when there's not enough space to fit it (like in "Uni/tead"), and only a very wide line after an explicit new line will trigger the font size reduction.
 * One or two blocks are wide enough. Return the native name as it is. Write one line. The literal is always the native name itself.
 */
export function translationPillLabel(code: string, pillCount: number): string {
  const name = translationLanguageName(code);
  const paren = name.search(/[(（]/u);
  if (pillCount < 3 || paren <= 0) return name;
  return `${unbreakable(name.slice(0, paren).trimEnd())}\n${unbreakable(name.slice(paren))}`;
}
