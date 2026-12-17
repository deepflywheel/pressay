import { COMMAND_LIMITS, type CommandRequestBody, type DictationContext } from '@pressay/contracts';

function prefix(text: string, length: number): string {
  const result = text.slice(0, length);
  return /[\uD800-\uDBFF]$/u.test(result) ? result.slice(0, -1) : result;
}

function suffix(text: string, length: number): string {
  const result = text.slice(-length);
  return /^[\uDC00-\uDFFF]/u.test(result) ? result.slice(1) : result;
}

/** The magnitude estimation used for the reference end is not the exact number of tokens in the model tokenizer. */
function estimatedTokens(text: string): number {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (han / Math.max(text.length, 1) > 0.3) return Math.ceil(text.length / 1.3);
  return Math.ceil(Math.max(text.length / 4, (text.match(/\S+/gu)?.length ?? 0) * 1.3));
}

export function trimContextSelection(context: DictationContext): DictationContext {
  if (context.input?.selected === undefined) return context;
  let selected = prefix(context.input.selected, 30000);
  if (estimatedTokens(selected) > 5000) {
    const original = selected;
    let low = 0,
      high = Math.floor(original.length / 2);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const candidate = prefix(original, middle) + '...' + suffix(original, middle);
      if (estimatedTokens(candidate) <= 5000) low = middle;
      else high = middle - 1;
    }
    selected = prefix(original, low) + '...' + suffix(original, low);
  }
  return { ...context, input: { ...context.input, selected } };
}

export function writingContext(context: DictationContext | null): CommandRequestBody['context'] {
  const before = suffix(context?.input?.before ?? '', COMMAND_LIMITS.beforeMaxLength);
  const after = prefix(context?.input?.after ?? '', COMMAND_LIMITS.afterMaxLength);
  return before || after
    ? { ...(before ? { before } : {}), ...(after ? { after } : {}) }
    : undefined;
}
