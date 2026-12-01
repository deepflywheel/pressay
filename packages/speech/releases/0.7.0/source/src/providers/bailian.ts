import type { ProviderEvent, ProviderSession, ProviderSessionConfig } from './protocol.js';
import { BAILIAN_TERM_BUDGET, applyTermBudget } from './term-budget.js';

/** Qwen-Audio-3.0-ASR-Flash-Streaming utilizes the DashScope duplex task protocol. */
export class BailianSession implements ProviderSession {
  private readonly taskId = createTaskId();

  constructor(private readonly config: ProviderSessionConfig) {}

  buildUrl(): string {
    return this.config.websocketUrl;
  }

  headers(): Record<string, string> {
    return { authorization: `Bearer ${this.config.credentialSecret}` };
  }

  openMessages(): readonly string[] {
    const vocabulary = buildVocabulary(this.config.context?.terms ?? []);
    return [
      JSON.stringify({
        header: {
          action: 'run-task',
          task_id: this.taskId,
          streaming: 'duplex',
        },
        payload: {
          task_group: 'audio',
          task: 'asr',
          function: 'recognition',
          model: this.config.model,
          parameters: {
            sample_rate: this.config.sampleRateHz,
            format: 'opus',
            semantic_punctuation_enabled: false,
            ...(Object.keys(vocabulary).length > 0 ? { vocabulary } : {}),
          },
          input: {},
        },
      }),
    ];
  }

  readyOnOpen(): boolean {
    return false;
  }

  encodeAudio(frame: Uint8Array): Uint8Array {
    return frame;
  }

  finishMessages(): readonly string[] {
    return [
      JSON.stringify({
        header: {
          action: 'finish-task',
          task_id: this.taskId,
          streaming: 'duplex',
        },
        payload: { input: {} },
      }),
    ];
  }

  decode(value: unknown): readonly ProviderEvent[] {
    const message = value as {
      readonly header?: {
        readonly event?: string;
        readonly error_code?: string;
      };
      readonly payload?: {
        readonly output?: {
          readonly sentence?: {
            readonly text?: string;
            readonly sentence_end?: boolean;
            readonly begin_time?: number;
            readonly end_time?: number | null;
            readonly language?: string;
          };
        };
      };
    };
    const event = message.header?.event;
    if (event === 'task-started') return [{ type: 'ready' }];
    if (event === 'task-finished') return [{ type: 'finalized' }];
    if (event === 'task-failed') return [this.mapError(message.header?.error_code)];
    if (event !== 'result-generated') return [];

    const sentence = message.payload?.output?.sentence;
    const text = sentence?.text ?? '';
    if (!text.trim()) return [];
    const timing = {
      ...(typeof sentence?.begin_time === 'number' ? { startMs: sentence.begin_time } : {}),
      ...(typeof sentence?.end_time === 'number' ? { endMs: sentence.end_time } : {}),
    };
    return sentence?.sentence_end
      ? [
          {
            type: 'final',
            text,
            ...timing,
            ...(sentence.language ? { language: sentence.language } : {}),
          },
        ]
      : [{ type: 'partial', text, ...timing }];
  }

  private mapError(rawCode: unknown): ProviderEvent {
    const code = typeof rawCode === 'string' ? rawCode.toLowerCase() : '';
    if (code.includes('rate') || code.includes('throttl') || code.includes('429')) {
      return {
        type: 'error',
        code: 'rate_limited',
        message: '语音供应商限流',
        retryable: true,
      };
    }
    if (code.includes('auth') || code.includes('key') || code.includes('401')) {
      return {
        type: 'error',
        code: 'invalid_grant',
        message: '语音供应商拒绝当前凭据',
        retryable: false,
      };
    }
    return {
      type: 'error',
      code: 'unavailable',
      message: '语音供应商返回错误',
      retryable: true,
    };
  }
}

function buildVocabulary(terms: readonly string[]): Record<string, number> {
  const vocabulary: Record<string, number> = {};
  // First, pass the unified budget; then, perform a rigorous word form validation. Neither process terminates individual terms, but rather decides the overall selection.
  for (const term of applyTermBudget(terms, BAILIAN_TERM_BUDGET).terms) {
    if (!isValidVocabularyTerm(term) || term in vocabulary) continue;
    vocabulary[term] = 4;
  }
  return vocabulary;
}

function isValidVocabularyTerm(term: string): boolean {
  if (/[^\u0000-\u007f]/u.test(term)) return Array.from(term).length <= 15;
  return term.split(/\s+/u).length <= 7;
}

function createTaskId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid.replaceAll('-', '');
  let value = '';
  for (let index = 0; index < 32; index += 1) {
    value += Math.floor(Math.random() * 16).toString(16);
  }
  return value;
}
