import { describe, expect, it } from 'vitest';

import { commandRequestDigest } from '../../src/modules/writing/request-digest.js';

const request = {
  requestId: 'request-a',
  text: '原始正文',
  instruction: '改得更简洁',
  vocabulary: [{ term: 'Pressay', heardAs: ['普雷赛'] }],
} as const;

describe('指令请求摘要', () => {
  it('[command.idempotency-ignores-id] requestId 不参与摘要，对象键顺序也不影响摘要', () => {
    const reordered = {
      vocabulary: request.vocabulary,
      instruction: request.instruction,
      text: request.text,
      requestId: 'request-b',
    };

    expect(commandRequestDigest(reordered)).toBe(commandRequestDigest(request));
  });

  it('只忽略顶层幂等键，业务对象里未来出现的同名字段仍参与摘要', () => {
    expect(commandRequestDigest({ ...request, extension: { requestId: 'business-a' } })).not.toBe(
      commandRequestDigest({ ...request, extension: { requestId: 'business-b' } }),
    );
  });

  it('每个业务字段变化都会改变摘要，数组顺序也保留业务语义', () => {
    const variants: object[] = [
      { ...request, text: '另一段正文' },
      { ...request, instruction: '改得更正式' },
      { ...request, vocabulary: [{ term: 'Pressay', heardAs: ['另一个读音'] }] },
      {
        ...request,
        vocabulary: [
          { term: 'A', heardAs: [] },
          { term: 'B', heardAs: [] },
        ],
      },
      {
        ...request,
        vocabulary: [
          { term: 'B', heardAs: [] },
          { term: 'A', heardAs: [] },
        ],
      },
    ];
    const baseline = commandRequestDigest(request);
    for (const variant of variants.slice(0, 3)) {
      expect(commandRequestDigest(variant)).not.toBe(baseline);
    }

    expect(commandRequestDigest(variants[3] as object)).not.toBe(
      commandRequestDigest(variants[4] as object),
    );
  });
});

it('显式写作语义参与幂等摘要，不能与旧请求合并', () => {
  expect(commandRequestDigest({ ...request, semantics: 'writing' })).not.toBe(
    commandRequestDigest(request),
  );
});
