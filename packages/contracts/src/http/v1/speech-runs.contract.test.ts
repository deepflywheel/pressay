import { describe, expect, it } from 'vitest';

import { CREATE_SPEECH_RUN_REQUEST_SCHEMA } from './speech-runs.contract.js';

describe('创建语音 run 的客户端支持范围', () => {
  it('只声明完整支持的供应商，不生成额外能力字段', () => {
    const body = { requestId: 'run-request', supportedProviderIds: ['soniox', 'bailian'] };

    expect(CREATE_SPEECH_RUN_REQUEST_SCHEMA.parse({ body })).toEqual({ body });
  });

  it('拒绝已移除的 capabilities 参数', () => {
    expect(
      CREATE_SPEECH_RUN_REQUEST_SCHEMA.safeParse({
        body: {
          requestId: 'run-request',
          capabilities: ['websocket_headers'],
        },
      }).success,
    ).toBe(false);
  });

  it('文件恢复只领取文字整理通道，拒绝混入实时识别路由参数', () => {
    const body = {
      requestId: 'file-recovery',
      fileTaskId: '7d1c2e4a-5b6f-4c8d-9e0f-1a2b3c4d5e6f',
      fileTranscript: '本机完整文字',
    };

    expect(CREATE_SPEECH_RUN_REQUEST_SCHEMA.parse({ body })).toEqual({ body });
    for (const routing of [
      { warmHolder: 'app' },
      { avoidProviderId: 'soniox' },
      { supportedProviderIds: ['soniox'] },
    ]) {
      const result = CREATE_SPEECH_RUN_REQUEST_SCHEMA.safeParse({ body: { ...body, ...routing } });
      expect(result.success, JSON.stringify(routing)).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toContainEqual(
          expect.objectContaining({
            message: '文件恢复不得同时申请实时识别能力',
          }),
        );
      }
    }
  });
});
