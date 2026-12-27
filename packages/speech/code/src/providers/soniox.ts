import type { ProviderEvent, ProviderSession, ProviderSessionConfig } from './protocol.js';
import { SONIOX_TERM_BUDGET, applyTermBudget } from './term-budget.js';

interface SonioxToken {
  readonly text?: unknown;
  readonly start_ms?: unknown;
  readonly end_ms?: unknown;
  readonly is_final?: unknown;
  readonly language?: unknown;
}

function tokenText(token: SonioxToken): string {
  return typeof token.text === 'string' ? token.text : '';
}

function tokenTime(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function isControlToken(text: string): boolean {
  return /^<[^>]+>$/.test(text.trim());
}

function addLanguageWeight(weights: Map<string, number>, language: unknown, text: string): void {
  const normalized =
    typeof language === 'string' ? language.toLowerCase().split('-')[0] : undefined;
  if (!normalized) return;
  const weight = [...text].filter((character) => /[\p{L}\p{N}]/u.test(character)).length;
  if (weight > 0) {
    weights.set(normalized, (weights.get(normalized) ?? 0) + weight);
  }
}

function dominantLanguage(...sources: readonly Map<string, number>[]): string | undefined {
  const totals = new Map<string, number>();
  for (const source of sources) {
    for (const [language, weight] of source) {
      totals.set(language, (totals.get(language) ?? 0) + weight);
    }
  }
  let winner: string | undefined;
  let winnerWeight = 0;
  for (const [language, weight] of totals) {
    if (weight > winnerWeight) {
      winner = language;
      winnerWeight = weight;
    }
  }
  return winner;
}

export class SonioxSession implements ProviderSession {
  private readonly finalLanguageWeights = new Map<string, number>();
  private previewLanguageWeights = new Map<string, number>();

  constructor(private readonly config: ProviderSessionConfig) {}

  get audioProgressSampleRateHz(): number {
    return this.config.sampleRateHz;
  }

  buildUrl(): string {
    return this.config.websocketUrl;
  }

  /**
   * Soniox credentials are sent with the connection: the `api_key` in the open connection message has been rejected since 2027-01-15.
   * Either the header or the sub-protocol list must be selected, and the transport will choose one based on the runtime capabilities.
   */
  headers(): Record<string, string> {
    return { authorization: `Bearer ${this.config.credentialSecret}` };
  }

  subprotocols(): readonly string[] {
    return ['soniox-api-key', this.config.credentialSecret];
  }

  openMessages(): readonly string[] {
    const { languageHints } = this.config;
    const sonioxTerms = applyTermBudget(this.config.context?.terms ?? [], SONIOX_TERM_BUDGET).terms;
    return [
      JSON.stringify({
        model: this.config.model,
        audio_format: 'auto',
        ...(languageHints.length > 0
          ? {
              language_hints: [...languageHints],
              language_hints_strict: this.config.languageHintsStrict ?? false,
            }
          : {}),
        enable_language_identification: true,
        enable_endpoint_detection: this.config.enableEndpointDetection ?? false,
        ...(this.config.context
          ? {
              context: {
                ...(this.config.context.description?.trim()
                  ? { general: this.config.context.description.trim() }
                  : {}),
                ...(sonioxTerms.length > 0 ? { terms: sonioxTerms } : {}),
              },
            }
          : {}),
      }),
    ];
  }

  readyOnOpen(): boolean {
    return true;
  }

  encodeAudio(frame: Uint8Array): Uint8Array {
    return frame;
  }

  finishMessages(): readonly string[] {
    return [JSON.stringify({ type: 'finalize' })];
  }

  decode(value: unknown): readonly ProviderEvent[] {
    const payload = value as {
      readonly tokens?: unknown;
      readonly finished?: unknown;
      readonly error_code?: unknown;
      readonly error_message?: unknown;
      readonly total_audio_proc_ms?: unknown;
    };
    if (payload.error_code || payload.error_message) {
      return [this.mapError(payload.error_code)];
    }
    const tokens = Array.isArray(payload.tokens) ? (payload.tokens as SonioxToken[]) : [];
    const usable = tokens.filter((token) => !isControlToken(tokenText(token)));
    // Soniox final token is a one-time additional delivery, not replayable; do not replay using end_ms.
    // Missing or equal timestamps will silently discard a valid final value, such as a zero duration punctuation mark.
    const finalTokens = usable.filter((token) => token.is_final === true);
    const partialTokens = usable.filter((token) => token.is_final !== true);

    for (const token of finalTokens) {
      addLanguageWeight(this.finalLanguageWeights, token.language, tokenText(token));
    }
    const nextPreviewWeights = new Map<string, number>();
    for (const token of partialTokens) {
      addLanguageWeight(nextPreviewWeights, token.language, tokenText(token));
    }
    this.previewLanguageWeights = nextPreviewWeights;

    const events: ProviderEvent[] = [];
    if (finalTokens.length > 0) {
      const segment = this.segment(finalTokens);
      const language = dominantLanguage(this.finalLanguageWeights, this.previewLanguageWeights);
      events.push({
        type: 'final',
        text: segment.text,
        ...(language ? { language } : {}),
        startMs: segment.startMs,
        endMs: segment.endMs,
      });
    }
    if (partialTokens.length > 0) {
      const segment = this.segment(partialTokens);
      events.push({
        type: 'partial',
        text: segment.text,
        startMs: segment.startMs,
        endMs: segment.endMs,
      });
    }
    if (
      typeof payload.total_audio_proc_ms === 'number' &&
      Number.isFinite(payload.total_audio_proc_ms) &&
      payload.total_audio_proc_ms >= 0
    ) {
      events.push({ type: 'audio_progress', processedAudioMs: payload.total_audio_proc_ms });
    }
    const didFinalize =
      payload.finished === true ||
      tokens.some(
        (token) => token.is_final === true && tokenText(token).trim().toLowerCase() === '<fin>',
      );
    if (didFinalize) events.push({ type: 'finalized' });
    return events;
  }

  /** Keep the original text of the token, including all characters and spaces. The trimming of the display layer is handled by the product team. */
  private segment(tokens: readonly SonioxToken[]): {
    text: string;
    startMs: number;
    endMs: number;
  } {
    // Boundary punctuation can be untimed or timed well past the last spoken word.
    // Keep standalone punctuation events intact for consumers that display them.
    const words = tokens.filter((token) => /[\p{L}\p{N}]/u.test(tokenText(token)));
    const span = words.length ? words : tokens;
    const first = span[0];
    const last = span[span.length - 1];
    const startMs = tokenTime(first?.start_ms);
    return {
      text: tokens.map(tokenText).join(''),
      startMs,
      endMs: Math.max(startMs, tokenTime(last?.end_ms)),
    };
  }

  private mapError(rawCode: unknown): ProviderEvent {
    const code = Number(rawCode);
    if (code === 429) {
      return {
        type: 'error',
        code: 'rate_limited',
        message: '语音供应商限流',
        retryable: true,
      };
    }
    if (code === 401 || code === 402 || code === 403) {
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
