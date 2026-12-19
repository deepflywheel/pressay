import { z } from 'zod';
import type { CommandRequestBody, DisplayLocale, VocabularyTerm } from '@pressay/contracts';
import { LlmError, type LlmRuntime } from '@deepflywheel/llm';

import { raceRuntimes, type RaceBranch } from '../../integrations/llm/race.js';

import { logServerEvent } from '../../platform/logger.js';

import { countWords } from '@pressay/word-count';
import { dominantScript } from './language-integrity.js';
import { buildLegacyCommandPrompt } from '../../prompts-legacy/command.js';
import { buildHttpWritingPrompt } from '../../prompts/index.js';
import { completeRefinePrompt, getRefineRuntime } from '../../integrations/llm/refine-provider.js';

/**
 * Software Development Comment: The old call returns a complete replacement of the body, explicitly writing the semantics to return the body and delivery intent.
 *
 * Fail without degradation, no partial output return; client retains the content before execution with clear prompts.
 *, so all failures are thrown here.
 */

export interface RewriteInput {
  readonly context?: CommandRequestBody['context'];
  readonly displayLocale?: DisplayLocale | undefined;
  readonly semantics?: 'writing' | undefined;
  readonly text: string;
  readonly instruction: string | null;
  readonly vocabulary: readonly VocabularyTerm[];
  /** Triggered when all recipients leave; model call is interrupted, and no further payment is made for the situation where no one receives the service. */
  readonly signal?: AbortSignal;
}

export interface RewriteLlmUsage {
  readonly estimatedCallCount?: number;
  readonly model: string;
  readonly inputTokens?: number | undefined;
  readonly cacheReadInputTokens?: number | undefined;
  readonly cacheWriteInputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
}

export interface RewriteOutcome {
  readonly text: string;
  readonly wordCount: number;
  readonly delivery?: 'replace' | 'insert' | undefined;
  /** Token usage for this model call; default if the provider does not report. */
  readonly llmUsage?: RewriteLlmUsage | undefined;
  /** Settlement items for other branches during the race: No usage for those who failed on their own, estimated usage based on the winner's performance for those who were disqualified. */
  readonly raceUsage?: readonly RewriteLlmUsage[] | undefined;
}

export class RewriteUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RewriteUnavailableError';
  }
}

/**
 * The instruction itself cannot be executed faithfully, and the service being unavailable is a different matter: retrying the same instruction will never be successful.
 * The client must retain the original selection and return to the idle state for the user to record again. It should not prompt "Try again later".
 */
export class RewriteInstructionUnclearError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RewriteInstructionUnclearError';
  }
}

/**
 * Unique mapping from exceptions to product errors (the contract format "exit layer error"):
 * This section is shared for both streaming and non-streaming scenarios. Routing only recognizes the two classes `rewrite*`, and no longer distinguishes between `LlmError`.
 */
export function toRewriteError(error: unknown): Error {
  if (error instanceof RewriteUnavailableError) return error;
  if (error instanceof RewriteInstructionUnclearError) return error;
  if (error instanceof LlmError && error.code === 'timeout') {
    return new RewriteUnavailableError('模型请求超时');
  }
  // LlmError.message is a secure summary without prompt/completion, which can be passed directly.
  return new RewriteUnavailableError(String(error));
}

interface TextAffixes {
  readonly leading: string;
  readonly core: string;
  readonly trailing: string;
}

/**
 * The empty spaces at the beginning and end are content written by the user, not dirty data that needs to be cleaned up.
 *
 * The model should only see the text selected—send the leading and trailing empty lines together, it will automatically "normalize" them, and when the result covers the selection
 * The spacing between the segments arranged by the user is gone, and there is no warning. So, it's split into three segments: the prefix and suffix remain unchanged on the server side.
 * Only the middle section of the model is processed; it will be reassembled later. The entire blank input section is left empty, and the system still rejects it based on the empty content.
 */
function splitAffixes(text: string): TextAffixes {
  const leading = text.slice(0, text.length - text.trimStart().length);
  const trailing = text.slice(text.trimEnd().length);
  return { leading, core: text.slice(leading.length, text.length - trailing.length), trailing };
}

function buildPrompt(input: RewriteInput): ReturnType<typeof buildHttpWritingPrompt> {
  if (!input.instruction) throw new RewriteUnavailableError('指令为空');
  const promptInput = {
    text: input.text,
    instruction: input.instruction,
    vocabulary: input.vocabulary,
  };
  if (input.semantics !== 'writing') {
    return buildLegacyCommandPrompt({ ...promptInput, draftScript: dominantScript(input.text) });
  }
  return buildHttpWritingPrompt({
    ...promptInput,
    context: input.context,
    displayLocale: input.displayLocale,
  });
}

/**
 * The managed retrieval provider inline the source number in the text according to `[ref_N]` (@deepflywheel/llm).
 * The edited result will be written back entirely to the user's draft, and the source number will just be noise there—structured citation is what matters.
 * The carrier of source facts, so all numbers in the text should be removed.
 */
const CITATION_MARKER_PATTERN = /(?:\[ref_\d+\])+/g;

const COMMAND_OUTPUT_MARKERS = {
  resultOpen: '<<<RESULT>>>',
  resultClose: '<<<END>>>',
  failureMarker: '__PRESSAY_EDIT_UNCLEAR__',
} as const;

/** The model occasionally encapsulates the results within code blocks or quotes; the result contract only retains the internal text. */
function stripDecoration(text: string): string {
  let output = text.trim();
  const fenced = /^```[a-zA-Z]*\n([\s\S]*?)\n?```$/.exec(output);
  if (fenced?.[1] !== undefined) output = fenced[1].trim();
  if (output.length >= 2 && output.startsWith('"') && output.endsWith('"')) {
    output = output.slice(1, -1);
  }
  return output.trim();
}

/**
 * Extract the text inside the result markers defined in prompts/command.md.
 *
 * The model does not consistently follow the rule of “avoid writing a preface”. In contrast, it adheres to format guidelines much more strictly: any text written outside of the designated format will be considered unacceptable.
 * The process description is structurally discarded here, rather than being self-regulated by the model. Take the first open marker to the last closed marker.
 * The content between the markers—even if fake markers are injected into the material, they will only appear inside the outer markers.
 * The user has confirmed that the text displayed in front of the door will not exceed the designated area. If the mark indicating the closed state is present, null will be returned, and the system will revert to the default behavior.
 */
function extractSentinelResult(raw: string): string | null {
  const open: string = COMMAND_OUTPUT_MARKERS.resultOpen;
  const close: string = COMMAND_OUTPUT_MARKERS.resultClose;
  const start = raw.indexOf(open);
  if (start === -1) return null;
  const end = raw.lastIndexOf(close);
  if (end === -1 || end < start + open.length) return raw.slice(start + open.length).trim();
  return raw.slice(start + open.length, end).trim();
}

/**
 * Unified Decision for Edit Final State: Model output failure marker.
 * Empty result, or exactly as written in the original text. Models are often returned as they were instead of using failure markers. Only markers are accepted.
 * "Edited, can be undone" - not a single word has changed. All three options allow the client to keep the original text and ask the user to record it again, without pretending to be a service failure.
 */
function finalizeEditOutput(source: string, raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === COMMAND_OUTPUT_MARKERS.failureMarker) {
    throw new RewriteInstructionUnclearError('指令不明确');
  }
  const extracted = extractSentinelResult(trimmed) ?? stripDecoration(trimmed);
  const output = extracted.replace(CITATION_MARKER_PATTERN, '').trim();
  if (output === COMMAND_OUTPUT_MARKERS.failureMarker) {
    throw new RewriteInstructionUnclearError('指令不明确');
  }
  if (!output) throw new RewriteUnavailableError('模型返回了空结果');
  if (output === source) {
    throw new RewriteInstructionUnclearError('指令没有改动选中文字');
  }
  return output;
}

/** Keep useful word separators and line breaks, but avoid stray spaces at Chinese sentence boundaries. */
function joinWritingText(text: string, context: NonNullable<RewriteInput['context']>): string {
  if (/[。！？；，、]$/u.test(context.before ?? ''))
    text = text.replace(/^ +(?=\p{Script=Han})/u, '');
  if (/^[。！？；，、]/u.test(context.after ?? '')) text = text.replace(/ +$/u, '');
  return text;
}

const writingOutputSchema = z.union([
  z
    .object({
      delivery: z.enum(['replace', 'insert']),
      text: z.string().refine((value) => value.trim().length > 0),
    })
    .strict(),
  z.object({ fail: z.enum(['missing_info', 'capability_unavailable']) }).strict(),
]);

export async function executeRewrite(
  input: RewriteInput,
  runtime: LlmRuntime | null = getRefineRuntime(),
): Promise<RewriteOutcome> {
  const { leading, core, trailing } = splitAffixes(input.text);
  const writing = input.semantics === 'writing';
  if (!core && !writing) throw new RewriteUnavailableError('选中文字为空');
  if (!runtime) throw new RewriteUnavailableError('当前 Realm 未配置文本模型');

  const messages = buildPrompt({ ...input, text: core });

  const startedAt = Date.now();
  let llmUsage: RewriteLlmUsage | undefined;
  try {
    const content = await completeRefinePrompt(
      {
        messages,
        onUsage: (usage, model) => {
          llmUsage = { model, ...usage };
        },
        // Retrieval is just a tool provided by the runtime environment:
        // If the adapter does not declare its capabilities, it should not be used. GPT-5.6 will reject the entire request.
        ...(!writing && runtime.identity.capabilities?.search
          ? { search: { mode: 'auto' } as const }
          : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      },
      runtime,
    );
    let delivery: 'replace' | 'insert' | undefined;
    let finalText: string;
    if (writing) {
      const result = writingOutputSchema.parse(JSON.parse(content));
      if ('fail' in result) throw new RewriteInstructionUnclearError('写作要求无法执行');
      delivery = result.delivery;
      if (delivery === 'replace' && !core) throw new RewriteUnavailableError('空素材不能替换');
      const output =
        delivery === 'insert' && input.context
          ? joinWritingText(result.text, input.context)
          : result.text.trim();
      if (delivery === 'replace' && output === core)
        throw new RewriteInstructionUnclearError('未改变素材');
      finalText = delivery === 'replace' ? `${leading}${output}${trailing}` : output;
    } else {
      const coreOutput = finalizeEditOutput(core, content);
      finalText = `${leading}${coreOutput}${trailing}`;
    }

    let systemChars = 0;
    let userChars = 0;
    // User messages contain independent cache prefixes, if any. The length is determined by the number of UTF-16 code units in JavaScript.
    for (const message of messages) {
      if (message.role === 'system') systemChars += message.content.length;
      if (message.role === 'user' && typeof message.content === 'string')
        userChars += message.content.length;
    }
    logServerEvent('info', {
      eventName: 'writing.rewrite.completed',
      attrs: {
        latency_ms: Date.now() - startedAt,
        system_chars: systemChars,
        user_chars: userChars,
        output_chars: finalText.length,
        provider: runtime.identity.provider,
        model: runtime.identity.model,
      },
    });
    return {
      text: finalText,
      wordCount: countWords(finalText),
      llmUsage,
      ...(delivery ? { delivery } : {}),
    };
  } catch (error) {
    throw toRewriteError(error);
  }
}

/**
 * Old version two-way rewriting competes to obtain the first qualified result. The current command entry uses the priority competition of command-race.ts.
 * If all attempts fail, return immediately if any judgment states "instruction unclear" — that is the final state given by the model, not a service failure.
 */
export async function executeRewriteRace(
  input: RewriteInput,
  branches: readonly RaceBranch[],
): Promise<RewriteOutcome> {
  if (branches.length === 1) return executeRewrite(input, branches[0]!.runtime);
  const settled = await raceRuntimes(
    branches,
    (runtime, signal) => executeRewrite({ ...input, signal }, runtime),
    {
      signal: input.signal,
      pickError: (errors) =>
        errors.find((error) => error instanceof RewriteInstructionUnclearError) ?? errors[0],
    },
  );
  const model = (index: number): string => branches[index]!.runtime.identity.model;
  const { model: _winnerModel, ...winnerUsage } = settled.value.llmUsage ?? {
    model: model(settled.winner),
  };
  return {
    ...settled.value,
    llmUsage: settled.value.llmUsage ?? { model: model(settled.winner) },
    raceUsage: [
      ...settled.failed.map((index) => ({ model: model(index) })),
      ...settled.cancelled.map((index) => ({
        model: model(index),
        ...winnerUsage,
        estimatedCallCount: 1,
      })),
    ],
  };
}
