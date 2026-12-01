import type { Buffer } from 'node:buffer';
import type { SpeechRecognitionContext } from '../contract.js';
import { applyTermBudget, BAILIAN_TERM_BUDGET } from '../providers/term-budget.js';
import { SpeechFileError } from './error.js';
import {
  FILE_ENDPOINTS,
  type SpeechFileGrant,
  type DirectSpeechFileResult,
} from './direct-contract.js';

const languages = new Set(
  'zh en ja ko vi th id ms tl hi ar fr de es pt ru it nl sv da fi no el pl cs hu ro bg hr sk'.split(
    ' ',
  ),
);

/** Only accepts Ogg/Opus files verified through the public entrance; responsible for mapping the Bailian file protocol, does not automatically retry. */
export async function transcribeBailianFile(options: {
  grant: Extract<SpeechFileGrant, { provider: 'bailian' }>;
  audio: Buffer;
  languageHints?: readonly string[];
  context?: SpeechRecognitionContext;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}): Promise<DirectSpeechFileResult> {
  const { grant, audio } = options;
  const terms = applyTermBudget(options.context?.terms ?? [], BAILIAN_TERM_BUDGET).terms;
  const hints = [
    ...new Set((options.languageHints ?? []).map((value) => value.toLowerCase().split('-')[0]!)),
  ]
    .filter((value) => languages.has(value))
    .slice(0, 4);
  const description = [...(options.context?.description ?? '')].slice(0, 400).join('');
  options.signal?.throwIfAborted();
  const signal = AbortSignal.any([
    AbortSignal.timeout(120_000),
    ...(options.signal ? [options.signal] : []),
  ]);
  let response: Response;
  try {
    response = await (options.fetch ?? globalThis.fetch)(FILE_ENDPOINTS[grant.region], {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        authorization: `Bearer ${grant.credentialSecret}`,
        'content-type': 'application/json',
        'X-DashScope-SSE': 'disable',
      },
      body: JSON.stringify({
        model: grant.model,
        input: {
          messages: [
            ...(description
              ? [{ role: 'user', content: [{ type: 'input_text', text: description }] }]
              : []),
            {
              role: 'user',
              content: [
                {
                  type: 'input_audio',
                  input_audio: { data: `data:audio/ogg;base64,${audio.toString('base64')}` },
                },
              ],
            },
          ],
        },
        parameters: {
          format: 'opus',
          ...(terms.length
            ? { vocabulary: Object.fromEntries(terms.map((term) => [term, 5])) }
            : {}),
          ...(hints.length ? { language_hints: hints } : {}),
        },
      }),
    });
  } catch {
    throw new SpeechFileError('create_unknown', '文件识别结果未知', false, 'unknown');
  }
  if (!response.ok) {
    const rejected = [400, 401, 403, 413, 422, 429].includes(response.status);
    throw new SpeechFileError(
      rejected ? 'unavailable' : 'create_unknown',
      '文件识别未完成',
      false,
      rejected ? 'rejected' : 'unknown',
    );
  }
  const body = (await response.json().catch(() => null)) as {
    request_id?: unknown;
    output?: { text?: unknown };
    usage?: { duration?: unknown };
  } | null;
  if (
    typeof body?.request_id !== 'string' ||
    !body.request_id ||
    typeof body.output?.text !== 'string'
  ) {
    throw new SpeechFileError('create_unknown', '文件识别响应无法确认', false, 'unknown');
  }
  const duration = body.usage?.duration;
  return {
    provider: 'bailian',
    requestId: body.request_id,
    text: body.output.text,
    usage:
      typeof duration === 'number' && Number.isFinite(duration) && duration >= 0
        ? { audioDurationMs: duration * 1000 }
        : {},
  };
}
