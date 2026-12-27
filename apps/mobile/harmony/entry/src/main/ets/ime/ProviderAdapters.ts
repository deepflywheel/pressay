/**
 * Mirror implementation of the ASR provider protocols for the HarmonyOS IME.
 *
 * `packages/speech/code` (TS adapter) is the single source of truth for protocol facts. This file maps item by
 * item to Android `PressayProviderAdapters.kt` and must stay consistent with
 * `packages/speech/code/fixtures/provider-conformance.json`; never extend or deviate from the protocol here.
 */
import util from '@ohos.util';

export type ProviderDecodeEvent =
  | { kind: 'ready' }
  | {
      kind: 'transcript';
      text: string;
      language: string | null;
      isFinal: boolean;
      startMs?: number;
      endMs?: number;
    }
  | { kind: 'audioProgress'; processedAudioMs: number }
  | { kind: 'finalized' }
  | { kind: 'failure'; retryable: boolean };

export interface ProviderSessionInput {
  model: string;
  credentialSecret: string;
  websocketUrl: string;
  sampleRateHz: number;
  /** Provider bias terms: array of surface-form strings; `heardAs` is stripped by the caller and never reaches
   * ASR. */
  terms: string[];
  languageHints: string[];
}

export interface ProviderAdapter {
  readonly providerId: string;
  /** true: ready as soon as the open frame is sent; false: wait for the provider's ready event. */
  readonly readyOnOpen: boolean;
  readonly networkFrameBytes: number;
  isTrustedHost(host: string): boolean;
  buildUrl(input: ProviderSessionInput): string;
  headers(input: ProviderSessionInput): Record<string, string>;
  openMessages(input: ProviderSessionInput): string[];
  finishMessages(): string[];
  decode(message: Record<string, unknown>): ProviderDecodeEvent[];
}

/** Providers this mirror actually implements; the ticket request declares its capability set from this. */
export const SUPPORTED_PROVIDER_IDS = ['soniox', 'bailian'];
const SAMPLE_BYTES_PER_MS = (16_000 * 2) / 1_000;
export const DEFAULT_FRAME_BYTES = SAMPLE_BYTES_PER_MS * 20;

/** Adapters hold per-connection state (language weights / task id), so create a new one for every connection. */
export function createProviderAdapter(providerId: string): ProviderAdapter | null {
  if (providerId === 'soniox') return new SonioxAdapter();
  if (providerId === 'bailian') return new BailianAdapter();
  return null;
}

function audioTime(source: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = source?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : undefined;
}

const isControlToken = (text: string): boolean => /^<[^>]+>$/.test(text.trim());

function addLanguageWeight(
  weights: Map<string, number>,
  language: string | null,
  text: string,
): void {
  const normalized = language?.toLowerCase().split('-')[0];
  if (!normalized) return;
  const weight = Array.from(text).filter((char) => /[\p{L}\p{N}]/u.test(char)).length;
  if (weight > 0) weights.set(normalized, (weights.get(normalized) ?? 0) + weight);
}

function dominantLanguage(...sources: Map<string, number>[]): string | null {
  const totals = new Map<string, number>();
  for (const source of sources)
    for (const [language, weight] of source)
      totals.set(language, (totals.get(language) ?? 0) + weight);
  let best: string | null = null;
  let bestWeight = 0;
  for (const [language, weight] of totals)
    if (weight > bestWeight) {
      best = language;
      bestWeight = weight;
    }
  return best;
}

class SonioxAdapter implements ProviderAdapter {
  readonly providerId = 'soniox';
  readonly readyOnOpen = true;
  readonly networkFrameBytes = DEFAULT_FRAME_BYTES;
  private readonly finalLanguageWeights = new Map<string, number>();
  private previewLanguageWeights = new Map<string, number>();

  isTrustedHost(host: string): boolean {
    return host === 'soniox.com' || host.endsWith('.soniox.com');
  }
  buildUrl(input: ProviderSessionInput): string {
    return input.websocketUrl;
  }
  // Soniox credentials are sent with the connection; an api_key in the stream-start message is rejected from
  // 2027-01-15 on.
  headers(input: ProviderSessionInput): Record<string, string> {
    return { authorization: `Bearer ${input.credentialSecret}` };
  }

  openMessages(input: ProviderSessionInput): string[] {
    const config: Record<string, unknown> = { model: input.model, audio_format: 'auto' };
    if (input.languageHints.length > 0) {
      config.language_hints = input.languageHints;
      config.language_hints_strict = false;
    }
    config.enable_language_identification = true;
    config.enable_endpoint_detection = false;
    if (input.terms.length > 0) config.context = { terms: input.terms };
    return [JSON.stringify(config)];
  }

  finishMessages(): string[] {
    return [JSON.stringify({ type: 'finalize' })];
  }

  decode(message: Record<string, unknown>): ProviderDecodeEvent[] {
    if ('error_code' in message || 'error_message' in message) {
      const code = Number(message.error_code);
      return [{ kind: 'failure', retryable: ![401, 402, 403].includes(code) }];
    }
    const tokens = Array.isArray(message.tokens)
      ? (message.tokens as Record<string, unknown>[])
      : [];
    let finals = '';
    let partials = '';
    let finalStartMs: number | undefined;
    let partialStartMs: number | undefined;
    let partialEndMs = 0;
    let finalEndMs = 0;
    let finalized = message.finished === true;
    const nextPreviewWeights = new Map<string, number>();
    for (const token of tokens) {
      if (!token || typeof token !== 'object') continue;
      const text = typeof token.text === 'string' ? token.text : '';
      const isFinal = token.is_final === true;
      if (isFinal && text.trim().toLowerCase() === '<fin>') finalized = true;
      if (isControlToken(text)) continue;
      const language =
        typeof token.language === 'string' && token.language.trim() ? token.language : null;
      const spoken = /[\p{L}\p{N}]/u.test(text);
      if (isFinal) {
        if (spoken) {
          finalStartMs ??= audioTime(token, 'start_ms') ?? 0;
          finalEndMs = Math.max(finalStartMs, audioTime(token, 'end_ms') ?? 0);
        }
        finals += text;
        addLanguageWeight(this.finalLanguageWeights, language, text);
      } else {
        if (spoken) {
          partialStartMs ??= audioTime(token, 'start_ms') ?? 0;
          partialEndMs = Math.max(partialStartMs, audioTime(token, 'end_ms') ?? 0);
        }
        partials += text;
        addLanguageWeight(nextPreviewWeights, language, text);
      }
    }
    this.previewLanguageWeights = nextPreviewWeights;
    const events: ProviderDecodeEvent[] = [];
    if (finals) {
      events.push({
        kind: 'transcript',
        text: finals,
        language: dominantLanguage(this.finalLanguageWeights, this.previewLanguageWeights),
        isFinal: true,
        startMs: finalStartMs ?? 0,
        endMs: finalEndMs,
      });
    }
    if (partials)
      events.push({
        kind: 'transcript',
        text: partials,
        language: null,
        isFinal: false,
        startMs: partialStartMs ?? 0,
        endMs: partialEndMs,
      });
    const progress = message.total_audio_proc_ms;
    if (typeof progress === 'number' && Number.isFinite(progress) && progress >= 0)
      events.push({ kind: 'audioProgress', processedAudioMs: progress });
    if (finalized) events.push({ kind: 'finalized' });
    return events;
  }
}

class BailianAdapter implements ProviderAdapter {
  readonly providerId = 'bailian';
  readonly readyOnOpen = false;
  readonly networkFrameBytes = DEFAULT_FRAME_BYTES;
  private readonly taskId = util.generateRandomUUID(false).replace(/-/g, '');

  isTrustedHost(host: string): boolean {
    return host === 'dashscope.aliyuncs.com';
  }
  buildUrl(input: ProviderSessionInput): string {
    return input.websocketUrl;
  }
  headers(input: ProviderSessionInput): Record<string, string> {
    return { authorization: `Bearer ${input.credentialSecret}` };
  }

  openMessages(input: ProviderSessionInput): string[] {
    const vocabulary = this.buildVocabulary(input.terms);
    const parameters: Record<string, unknown> = {
      sample_rate: input.sampleRateHz,
      format: 'opus',
      semantic_punctuation_enabled: false,
    };
    if (Object.keys(vocabulary).length > 0) parameters.vocabulary = vocabulary;
    return [
      JSON.stringify({
        header: { action: 'run-task', task_id: this.taskId, streaming: 'duplex' },
        payload: {
          task_group: 'audio',
          task: 'asr',
          function: 'recognition',
          model: input.model,
          parameters,
          input: {},
        },
      }),
    ];
  }

  finishMessages(): string[] {
    return [
      JSON.stringify({
        header: { action: 'finish-task', task_id: this.taskId, streaming: 'duplex' },
        payload: { input: {} },
      }),
    ];
  }

  decode(message: Record<string, unknown>): ProviderDecodeEvent[] {
    const header = message.header as Record<string, unknown> | undefined;
    switch (header?.event) {
      case 'task-started':
        return [{ kind: 'ready' }];
      case 'task-finished':
        return [{ kind: 'finalized' }];
      case 'task-failed': {
        const code = String(header.error_code ?? '').toLowerCase();
        const invalidGrant = code.includes('auth') || code.includes('key') || code.includes('401');
        return [{ kind: 'failure', retryable: !invalidGrant }];
      }
      case 'result-generated': {
        const payload = message.payload as Record<string, unknown> | undefined;
        const output = payload?.output as Record<string, unknown> | undefined;
        const sentence = output?.sentence as Record<string, unknown> | undefined;
        const text = typeof sentence?.text === 'string' ? sentence.text : '';
        if (!text.trim()) return [];
        const language =
          typeof sentence?.language === 'string' && sentence.language.trim()
            ? sentence.language
            : null;
        return [
          {
            kind: 'transcript',
            text,
            language,
            isFinal: sentence?.sentence_end === true,
            startMs: audioTime(sentence, 'begin_time'),
            endMs: audioTime(sentence, 'end_time'),
          },
        ];
      }
      default:
        return [];
    }
  }

  private buildVocabulary(terms: string[]): Record<string, number> {
    const vocabulary: Record<string, number> = {};
    let count = 0;
    for (const raw of terms) {
      const term = raw.trim();
      if (!term || term in vocabulary || !isValidVocabularyTerm(term)) continue;
      vocabulary[term] = 4;
      if (++count >= 2_000) break;
    }
    return vocabulary;
  }
}

function isValidVocabularyTerm(term: string): boolean {
  return Array.from(term).some((char) => char.codePointAt(0)! > 0x7f)
    ? Array.from(term).length <= 15
    : term.split(/\s+/).length <= 7;
}
