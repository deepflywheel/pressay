import { z } from 'zod';
import {
  applyExactTextPatch,
  EXACT_TEXT_PATCH_SCHEMA,
  PATCH_EOF,
  PatchRejectedError,
} from './exact-text-patch.js';

const OUTPUT = z
  .object({
    rest: z.string(),
    edits: EXACT_TEXT_PATCH_SCHEMA,
    text: z.string(),
  })
  .strict();

export function parseSegment(output: string, previous: string, raw: string, finalTail: boolean) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new PatchRejectedError('invalid_json', '段输出不是合法 JSON');
  }
  const result = OUTPUT.safeParse(parsed);
  if (!result.success)
    throw new PatchRejectedError('invalid_shape', '段输出必须包含 rest、edits、text');
  const { rest, edits, text } = result.data;
  const boundary = raw.length - rest.length;
  const splitsScalar =
    boundary > 0 &&
    /^[\uDC00-\uDFFF]/u.test(rest) &&
    /[\uD800-\uDBFF]$/u.test(raw.slice(0, boundary));
  if (!raw.endsWith(rest) || splitsScalar || (finalTail && rest !== '')) {
    throw new PatchRejectedError('invalid_rest', 'rest 必须是原文后缀，末段必须为空');
  }
  if (edits.some(([, target]) => target === PATCH_EOF)) {
    throw new PatchRejectedError('invalid_content', '追加正文必须使用 text');
  }
  if (rest.length === raw.length && text !== '') {
    throw new PatchRejectedError('invalid_content', '未消耗原文时不能生成新正文');
  }
  const formattedText = applyExactTextPatch(previous, edits, 100_000 - text.length).text + text;
  return { formattedText, rest, patch: edits };
}
