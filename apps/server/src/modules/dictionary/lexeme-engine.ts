import { LlmError, type LlmUsage } from '@deepflywheel/llm';
import {
  CANDIDATE_LIMIT,
  DICTIONARY_AUTO_TERM_MAX_LENGTH,
  checkDictionaryWord,
  normalizeDictionaryWord,
  type DictionaryCandidate,
  type DictionaryCandidatesRequestBody,
} from '@pressay/contracts';

import { logServerEvent } from '../../platform/logger.js';

import { buildLexemePrompt } from '../../prompts/index.js';
import { boundedRaceBranches, raceRuntimes, type RaceBranch } from '../../integrations/llm/race.js';
import {
  completeRefinePrompt,
  getBoundedRuntime,
  getRefineRuntime,
} from '../../integrations/llm/refine-provider.js';

/**
 * Dictionary Judgment Engine: Model-based judgment, code assurance.
 *
 * The judgment rules can be found in the personal dictionary document's "Judgment and Indexing". This document is responsible for handling the model after it is returned.
 * All deterministic constraints—they are not written into the Prompt as requests, because what is written into the Prompt are expectations, while what is written into the code are constraints.
 * The only truth:
 *
 * - `word` Must appear word for word at the end of the text. `heardAs` Must appear word for word in the text to be written (fabricated).
 * Both sides are non-empty and not equal; `word` passes the term shape verification and does not exceed the automatic term length limit (whole sentences and empty strings).
 * Normalized deduplication, sharing the same criteria with the client
 * Sorted by appearance in the ending text and truncated to three items (repetition is evidence).
 *
 * No words available is not an error, return an empty array.
 */

const MAX_HEARD_AS_LENGTH = 80;

export class LexemeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LexemeUnavailableError';
  }
}

export type LexemeObservation = Omit<DictionaryCandidatesRequestBody, 'requestId'>;

/** The model often wraps the JSON in a frame or includes explanations before and after; only the first array literal is taken. */
function parseTerms(raw: string): unknown[] {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start === -1 || end <= start) return [];
  try {
    const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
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

/**
 * Converge the model's answers into facts. Any answer that does not satisfy the invariant should be directly discarded, without repair or retrying.
 * Fixing is equivalent to guessing for the model, and making a wrong guess does not result in an error.
 */
export function enforceLexemeInvariants(
  candidates: readonly unknown[],
  insertedText: string,
  fieldAfter: string,
): DictionaryCandidate[] {
  const kept: (DictionaryCandidate & { readonly occurrences: number })[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const { word, heardAs } = candidate as { word?: unknown; heardAs?: unknown };
    if (typeof word !== 'string' || typeof heardAs !== 'string') continue;

    const term = word.trim();
    const heard = heardAs.trim();
    if (!term || !heard || term === heard) continue;
    if (heard.length > MAX_HEARD_AS_LENGTH) continue;
    // Red lines indicate manual adjustment of the same caliber, with lengths determined by the automatic upper limit of dictionary "Entry and Management".
    const shape = checkDictionaryWord(term);
    if (!shape.ok || [...shape.word].length > DICTIONARY_AUTO_TERM_MAX_LENGTH) continue;
    // Substring invariant: A fabricated word ends here.
    if (!fieldAfter.includes(term) || !insertedText.includes(heard)) continue;

    const key = normalizeDictionaryWord(term);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kept.push({ word: term, heardAs: heard, occurrences: occurrences(fieldAfter, term) });
  }

  return kept
    .sort((left, right) => right.occurrences - left.occurrences)
    .slice(0, CANDIDATE_LIMIT)
    .map(({ word, heardAs }) => ({ word, heardAs }));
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
  configured?: readonly RaceBranch[],
): Promise<DictionaryCandidate[]> {
  // At the end, the entire box remains as written, indicating "no changes": no model adjustment.
  if (input.after.fullFieldContent.includes(input.insertedText)) return [];
  // The word learning algorithm uses a finite context model and a hundred trials to compete, see the product behavior for details on judgment and dictionary integration.
  const primary = configured ? null : (getBoundedRuntime() ?? getRefineRuntime());
  const branches = configured ?? (primary ? boundedRaceBranches(primary) : []);
  if (branches.length === 0)
    throw new LexemeUnavailableError('当前 Realm 未配置文本模型（DF_LLM_*）');

  const messages = buildLexemePrompt({
    insertedText: input.insertedText,
    fieldBefore: input.before.fullFieldContent,
    fieldAfter: input.after.fullFieldContent,
    applicationName: input.application?.name || null,
  });
  const usages: (LlmUsage | undefined)[] = branches.map(() => undefined);
  const model = (index: number): string => branches[index]!.runtime.identity.model;
  let raw: string;
  try {
    const settled = await raceRuntimes(
      branches,
      (runtime, signal, index) =>
        completeRefinePrompt(
          {
            messages,
            // Decision question, not a writing question: The temperature is set to 0, and the same changes are made within the same boundaries.
            temperature: 0,
            maxTokens: 512,
            signal,
            onUsage: (usage) => {
              usages[index] = usage;
            },
          },
          runtime,
        ),
      { signal: input.signal },
    );
    raw = settled.value;
    // Only the actual calls made are reported: for self-failed calls, a no-usage record is still generated.
    // The cancelled route had no provider reports, based on the estimated usage of the winning party.
    const report = (index: number, usage: LlmUsage | undefined): void => {
      if (usage) input.onUsage?.(usage, model(index));
    };
    const winnerUsage = usages[settled.winner];
    report(settled.winner, winnerUsage);
    for (const index of settled.failed) report(index, usages[index]);
    for (const index of settled.cancelled) report(index, winnerUsage);
  } catch (error) {
    for (let index = 0; index < branches.length; index += 1) {
      const usage = usages[index];
      if (usage) input.onUsage?.(usage, model(index));
    }
    // The mapping from upstream model failures to product errors is only performed once here;
    // The routing only recognizes LexemeUnavailableError. LlmError.message is a security digest and can be passed directly.
    if (error instanceof LlmError) throw new LexemeUnavailableError(String(error));
    throw error;
  }

  const parsed = parseTerms(raw);
  const terms = enforceLexemeInvariants(parsed, input.insertedText, input.after.fullFieldContent);
  logServerEvent('info', {
    eventName: 'lexeme.extracted',
    // Only count the quantity, never the words, text, or applications. Key names must end with a numerical suffix allowed by devlog (count/chars/…).
    // Otherwise, it will be silently discarded by the property filter—the diagnostic itself disappears, which is worse than not adding anything at all.
    attrs: {
      'lexeme.returned_count': parsed.length,
      'lexeme.kept_count': terms.length,
      'lexeme.inserted_chars': input.insertedText.length,
      'lexeme.after_chars': input.after.fullFieldContent.length,
    },
  });
  return terms;
}
