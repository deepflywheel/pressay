import { describe, expect, it } from 'vitest';
import { DICTATION_CONTEXT_SCHEMA } from './dictation-context.js';
import { SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA } from '../realtime/speech-flow.js';

describe('本轮口述旁证', () => {
  it('接受片段缺席，不接受越界正文和额外设备字段', () => {
    expect(DICTATION_CONTEXT_SCHEMA.parse({ input: { before: 'Pressay' } })).toEqual({
      input: { before: 'Pressay' },
    });
    expect(DICTATION_CONTEXT_SCHEMA.safeParse({ visibleText: '字'.repeat(10_001) }).success).toBe(
      false,
    );
    expect(DICTATION_CONTEXT_SCHEMA.safeParse({ visibleText: '𠀀'.repeat(5_001) }).success).toBe(
      false,
    );
    expect(DICTATION_CONTEXT_SCHEMA.safeParse({ processPath: '/private' }).success).toBe(false);
  });
  it('只允许第二版补充，身份由当前连接拥有', () => {
    expect(
      SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({
        type: 'context_update',
        revision: 2,
        context: {},
      }).success,
    ).toBe(true);
    expect(
      SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({
        type: 'context_update',
        revision: 3,
        context: {},
      }).success,
    ).toBe(false);
  });
});
