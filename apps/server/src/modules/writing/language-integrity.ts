const SCRIPT_MATCHERS = [
  ['han', /\p{Script=Han}/u],
  ['hiragana', /\p{Script=Hiragana}/u],
  ['katakana', /\p{Script=Katakana}/u],
  ['hangul', /\p{Script=Hangul}/u],
  ['arabic', /\p{Script=Arabic}/u],
  ['cyrillic', /\p{Script=Cyrillic}/u],
  ['devanagari', /\p{Script=Devanagari}/u],
  ['bengali', /\p{Script=Bengali}/u],
  ['gurmukhi', /\p{Script=Gurmukhi}/u],
  ['gujarati', /\p{Script=Gujarati}/u],
  ['kannada', /\p{Script=Kannada}/u],
  ['malayalam', /\p{Script=Malayalam}/u],
  ['tamil', /\p{Script=Tamil}/u],
  ['telugu', /\p{Script=Telugu}/u],
  ['thai', /\p{Script=Thai}/u],
  ['hebrew', /\p{Script=Hebrew}/u],
  ['greek', /\p{Script=Greek}/u],
  ['latin', /\p{Script=Latin}/u],
] as const;

type ScriptName = (typeof SCRIPT_MATCHERS)[number][0];
function scriptProfile(text: string): ScriptName | null {
  const counts = new Map<ScriptName, number>();
  for (const character of text) {
    const match = SCRIPT_MATCHERS.find(([, matcher]) => matcher.test(character));
    if (match) {
      counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
    }
  }
  const sorted = [...counts.entries()].sort((left, right) => right[1] - left[1]);
  const [dominant, dominantCount = 0] = sorted[0] ?? [];
  const total = sorted.reduce((sum, [, count]) => sum + count, 0);
  const runnerUp = sorted[1]?.[1] ?? 0;
  const reliable =
    dominantCount >= 4 &&
    dominantCount / Math.max(1, total) >= 0.45 &&
    dominantCount >= runnerUp * 1.25;
  return reliable ? (dominant ?? null) : null;
}

/**
 * Main text system; returns null when unreliable. The command mode uses it to generate a specific language to maintain the prompt line.
 * (prompts/command.md): The abstract "keep the original language" rule fails to control the model's "response in directive language"
 * The prior knowledge of the named text system is significantly more stable.
 */
export function dominantScript(text: string): string | null {
  return scriptProfile(text);
}
