// Capability Matrix and the unique judgment semantics of unsupported():
// Combination validity is queryable data, and the same validation is used before the product request and before sending to the adapter.

import { describe, expect, it } from 'vitest';

import { unsupported, type LlmCapabilities, type LlmRequest } from '../src/contract.js';

const FULL: LlmCapabilities = {
  search: true,
  vision: true,
  tools: true,
  jsonOutput: true,
  searchWithTools: true,
  searchWithVision: true,
};

const TEXT_REQUEST: LlmRequest = {
  messages: [{ role: 'user', content: 'hi' }],
};

const TOOL = { name: 'edit', parameters: { type: 'object' } };

function withSearch(request: LlmRequest): LlmRequest {
  return { ...request, search: { mode: 'auto' } };
}

describe('unsupported()', () => {
  it('全能力组合下常见请求均合法', () => {
    expect(unsupported(FULL, TEXT_REQUEST)).toBeNull();
    expect(unsupported(FULL, withSearch(TEXT_REQUEST))).toBeNull();
    expect(
      unsupported(FULL, withSearch({ ...TEXT_REQUEST, tools: [TOOL], toolChoice: 'auto' })),
    ).toBeNull();
    expect(
      unsupported(
        FULL,
        withSearch({
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'hi' },
                { type: 'image', data: new Uint8Array([1]), mimeType: 'image/png' },
              ],
            },
          ],
        }),
      ),
    ).toBeNull();
  });

  it('searchWithTools=false 时拒绝 search 与任何 tool 会话状态同用', () => {
    const caps = { ...FULL, searchWithTools: false };
    expect(unsupported(caps, withSearch({ ...TEXT_REQUEST, tools: [TOOL] }))).toMatch(/tools/);
    expect(
      unsupported(
        caps,
        withSearch({
          messages: [
            { role: 'tool', toolCallId: 'c1', content: 'r' },
            { role: 'user', content: 'hi' },
          ],
        }),
      ),
    ).toMatch(/tools/);
    expect(
      unsupported(
        caps,
        withSearch({
          messages: [
            {
              role: 'assistant',
              content: '',
              toolCalls: [{ id: 'c1', name: 'edit', arguments: '{}' }],
            },
            { role: 'user', content: 'hi' },
          ],
        }),
      ),
    ).toMatch(/tools/);
    // Tools remain valid without search.
    expect(unsupported(caps, { ...TEXT_REQUEST, tools: [TOOL] })).toBeNull();
  });

  it('searchWithVision=false 时拒绝 search 与多模态消息同用', () => {
    const caps = { ...FULL, searchWithVision: false };
    const multimodal: LlmRequest = {
      messages: [
        {
          role: 'user',
          content: [{ type: 'image', data: new Uint8Array([1]), mimeType: 'image/png' }],
        },
      ],
    };
    expect(unsupported(caps, withSearch(multimodal))).toMatch(/多模态/);
    expect(unsupported(caps, multimodal)).toBeNull();
  });

  it('缺省能力位一律按 false 保守处理', () => {
    const minimal: LlmCapabilities = { search: true, vision: true };
    expect(unsupported(minimal, { ...TEXT_REQUEST, tools: [TOOL] })).toMatch(/tools/);
    expect(unsupported(minimal, { ...TEXT_REQUEST, responseFormat: 'json_object' })).toMatch(
      /json_object/,
    );
    expect(unsupported(minimal, withSearch({ ...TEXT_REQUEST, tools: [TOOL] }))).toMatch(/tools/);
  });

  it('jsonOutput=false 拒绝 json_object；search 与 json_object 全局不支持', () => {
    expect(
      unsupported(
        { ...FULL, jsonOutput: false },
        { ...TEXT_REQUEST, responseFormat: 'json_object' },
      ),
    ).toMatch(/json_object/);
    expect(
      unsupported(FULL, withSearch({ ...TEXT_REQUEST, responseFormat: 'json_object' })),
    ).toMatch(/json_object/);
  });

  it('search / vision 基础能力关闭时给出对应原因', () => {
    expect(unsupported({ ...FULL, search: false }, withSearch(TEXT_REQUEST))).toMatch(/检索/);
    expect(
      unsupported(
        { ...FULL, vision: false },
        {
          messages: [
            {
              role: 'user',
              content: [{ type: 'image', data: new Uint8Array([1]), mimeType: 'image/png' }],
            },
          ],
        },
      ),
    ).toMatch(/图片/);
  });
});
