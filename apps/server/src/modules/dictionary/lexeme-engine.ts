import { diffChars } from 'diff';
import { LlmError, type LlmRuntime } from '@deepflywheel/llm';
import {
  CANDIDATE_LIMIT,
  DICTIONARY_AUTO_TERM_MAX_LENGTH,
  checkDictionaryWord,
  hasNewDictionaryPreedit,
  normalizeDictionaryWord,
  type DictionaryCandidate,
  type DictionaryCandidatesRequestBody,
} from '@pressay/contracts';

import { logServerEvent } from '../../platform/logger.js';

import { buildLexemePrompt } from '../../prompts/index.js';
import {
  completeRefinePrompt,
  getFullRefineRuntimes,
} from '../../integrations/llm/refine-provider.js';

const MAX_HEARD_AS_LENGTH = 80;

export class LexemeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LexemeUnavailableError';
  }
}

export type LexemeObservation = Omit<DictionaryCandidatesRequestBody, 'requestId'>;

/**
 * The model often wraps the JSON in a frame or includes explanations before and after; only the outermost array literal is taken.
 * Returns null when no array can be read, which counts as a failed answer rather than "no words".
 */
function parseTerms(raw: string): unknown[] | null {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function occurrences(text: string, needle: string): number {
  let count = 0;
  let from = text.indexOf(needle);
  while (from !== -1) {
    count += 1;
    from = text.indexOf(needle, from + 1);
  }
  return count;
}

// Align the complete snapshots once. Only matching character boundaries can
// delimit a correction. Never guess which copy of a repeated insertion was ours.
function alignEdits(input: LexemeObservation) {
  const before = input.before.fullFieldContent;
  const after = input.after.fullFieldContent;
  const start = before.indexOf(input.insertedText);
  if (start < 0 || before.lastIndexOf(input.insertedText) !== start) return null;
  // Bound synchronous diff work on large or unrelated snapshots.
  const changes = diffChars(before, after, { maxEditLength: 256 });
  if (!changes) return null;
  const boundaries = new Map<number, number[]>();
  let left = 0;
  let right = 0;
  const mark = () => {
    const points = boundaries.get(left);
    if (!points) boundaries.set(left, [right]);
    else if (!points.includes(right)) points.push(right);
  };
  mark();
  for (const change of changes) {
    if (change.removed) left += change.value.length;
    else if (change.added) right += change.value.length;
    else {
      mark();
      for (const character of change.value) {
        left += character.length;
        right += character.length;
        mark();
      }
    }
  }
  mark();
  return (word: string, heard: string) => {
    const text = input.insertedText;
    for (let from = text.indexOf(heard); from !== -1; from = text.indexOf(heard, from + 1)) {
      const index = start + from;
      for (const at of boundaries.get(index) ?? []) {
        if (
          after.startsWith(word, at) &&
          boundaries.get(index + heard.length)?.includes(at + word.length)
        )
          return true;
      }
    }
    return false;
  };
}

// Keep real word breaks (Web VTT -> WebVTT), but ignore punctuation,
// formatting, case, compatibility forms and changes in whitespace width.
function spelling(value: string) {
  return normalizeDictionaryWord(value)
    .replace(/[\p{P}\p{Cf}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function enforceLexemeInvariants(
  candidates: readonly unknown[],
  insertedText: string,
  fieldAfter: string,
  aligned = alignEdits({
    insertedText,
    before: { fullFieldContent: insertedText },
    after: { fullFieldContent: fieldAfter },
  }),
): DictionaryCandidate[] {
  if (!aligned) return [];
  const kept: (DictionaryCandidate & { readonly occurrences: number })[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const { word, heardAs } = candidate as { word?: unknown; heardAs?: unknown };
    if (typeof word !== 'string' || typeof heardAs !== 'string') continue;

    const term = word.trim();
    const heard = heardAs.trim();
    if (!term || !heard || heard.length > MAX_HEARD_AS_LENGTH) continue;
    if (!/\p{L}/u.test(term) || spelling(term) === spelling(heard)) continue;
    const shape = checkDictionaryWord(term);
    if (!shape.ok || [...shape.word].length > DICTIONARY_AUTO_TERM_MAX_LENGTH) continue;
    if (!fieldAfter.includes(term) || !insertedText.includes(heard)) continue;

    const key = normalizeDictionaryWord(term);
    if (!key || seen.has(key) || !aligned(term, heard)) continue;
    seen.add(key);
    kept.push({ word: term, heardAs: heard, occurrences: occurrences(fieldAfter, term) });
  }

  return kept
    .sort((left, right) => right.occurrences - left.occurrences)
    .slice(0, CANDIDATE_LIMIT)
    .map(({ word, heardAs }) => ({ word, heardAs }));
}

/**
 * Whole-judgment budget shared by every configured model. Mobile clients give up on the request after 30 s,
 * so the fallback chain must settle before that.
 */
export const LEXEME_TOTAL_BUDGET_MS = 25_000;

/**
 * One model's answer is usable when it parses to an array and, if it proposed anything, at least one candidate
 * survives the invariants. A well-formed empty array is a valid "nothing to learn" verdict, not a failure.
 * Unparseable output, or proposals that all fail the invariants, mean this model's judgment cannot be trusted.
 */
function settleAnswer(
  raw: string,
  input: LexemeObservation,
  aligned: (word: string, heard: string) => boolean,
): { readonly proposed: number; readonly terms: DictionaryCandidate[] } | null {
  const parsed = parseTerms(raw);
  if (!parsed) return null;
  // Classification stays between the model and the server. Old clients learn
  // every returned pair, so an unknown or missing class must fail closed.
  const supported = parsed.filter((candidate) => {
    if (!candidate || typeof candidate !== 'object' || !('kind' in candidate)) return false;
    return candidate.kind === 'name' || candidate.kind === 'term';
  });
  const terms = enforceLexemeInvariants(
    supported,
    input.insertedText,
    input.after.fullFieldContent,
    aligned,
  );
  if (parsed.length > 0 && terms.length === 0) return null;
  return { proposed: parsed.length, terms };
}

export async function extractLexemes(
  input: LexemeObservation & {
    readonly signal?: AbortSignal;
    /** Model token usage callback; dictionary determination is also an AI call, and cost records must be generated. */
    readonly onUsage?: (
      usage: {
        inputTokens?: number | undefined;
        cacheReadInputTokens?: number | undefined;
        cacheWriteInputTokens?: number | undefined;
        outputTokens?: number | undefined;
      },
      model: string,
    ) => void;
  },
  configured?: readonly LlmRuntime[],
  options: { readonly budgetMs?: number } = {},
): Promise<DictionaryCandidate[]> {
  // At the end, the entire box remains as written, indicating "no changes": no model adjustment.
  if (input.after.fullFieldContent.includes(input.insertedText)) return [];
  // Older clients may submit a provisional edit. Never propose its fragments.
  if (hasNewDictionaryPreedit(input.before.fullFieldContent, input.after.fullFieldContent))
    return [];
  const aligned = alignEdits(input);
  if (!aligned) return [];
  const runtimes = configured ?? getFullRefineRuntimes();
  if (runtimes.length === 0)
    throw new LexemeUnavailableError('当前 Realm 未配置文本模型（DF_LLM_*）');

  const messages = buildLexemePrompt({
    insertedText: input.insertedText,
    fieldBefore: input.before.fullFieldContent,
    fieldAfter: input.after.fullFieldContent,
    applicationName: input.application?.name || null,
  });
  const deadline = Date.now() + (options.budgetMs ?? LEXEME_TOTAL_BUDGET_MS);
  const errors: unknown[] = [];
  let rejectedAnswers = 0;

  // Models are tried one at a time in configured priority order; the next one starts only after the
  // previous one failed, so a healthy primary costs a single call.
  for (let index = 0; index < runtimes.length; index += 1) {
    input.signal?.throwIfAborted();
    const runtime = runtimes[index]!;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    // An even share of what is left keeps a hanging model from starving the ones after it.
    const attemptTimeout = AbortSignal.timeout(Math.ceil(remainingMs / (runtimes.length - index)));
    let raw: string;
    try {
      raw = await completeRefinePrompt(
        {
          messages,
          // Decision question, not a writing question: The temperature is set to 0, and the same changes are made within the same boundaries.
          temperature: 0,
          maxTokens: 512,
          signal: AbortSignal.any([attemptTimeout, ...(input.signal ? [input.signal] : [])]),
          // Every call actually made is settled, including ones that failed or timed out.
          onUsage: (usage, model) => input.onUsage?.(usage, model),
        },
        runtime,
      );
    } catch (error) {
      input.signal?.throwIfAborted();
      errors.push(
        attemptTimeout.aborted ? new LlmError('timeout', '词典判定单路超时', true) : error,
      );
      continue;
    }

    const answer = settleAnswer(raw, input, aligned);
    if (!answer) {
      rejectedAnswers += 1;
      continue;
    }
    logServerEvent('info', {
      eventName: 'lexeme.extracted',
      // Only count the quantity, never the words, text, or applications. Key names must end with a numerical suffix allowed by devlog (count/chars/…).
      // Otherwise, it will be silently discarded by the property filter—the diagnostic itself disappears, which is worse than not adding anything at all.
      attrs: {
        'lexeme.returned_count': answer.proposed,
        'lexeme.kept_count': answer.terms.length,
        'lexeme.attempt_count': index + 1,
        'lexeme.inserted_chars': input.insertedText.length,
        'lexeme.after_chars': input.after.fullFieldContent.length,
      },
    });
    return answer.terms;
  }

  // Exhausted without a usable answer. If any model did answer, the outcome is the same as a
  // single model answering badly before fallback existed: nothing learned this time.
  if (rejectedAnswers > 0) {
    logServerEvent('info', {
      eventName: 'lexeme.rejected',
      attrs: {
        'lexeme.rejected_count': rejectedAnswers,
        'lexeme.failed_count': errors.length,
      },
    });
    return [];
  }
  // Only upstream failures: report the highest-priority one. Anything that is not an LlmError is a bug, not an outage.
  const unexpected = errors.find((error) => !(error instanceof LlmError));
  if (unexpected) throw unexpected;
  throw new LexemeUnavailableError(
    String(errors[0] ?? new LlmError('timeout', '词典判定总时限耗尽', true)),
  );
}
