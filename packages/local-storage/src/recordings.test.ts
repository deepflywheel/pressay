import { describe, expect, it } from 'vitest';
import { RECORDING_MANIFEST_SCHEMA } from './recordings.js';

const recording = {
  version: 1,
  id: '851bc72c-d3c1-4271-963e-f6af7e47b0f7',
  createdAt: '2026-10-25T03:00:00.000Z',
  mode: 'dictation',
  state: 'sealed',
  sampleCount: 16000,
};
describe('录音元数据', () => {
  it('新记录无需删除期限、旧任务列表或重试计数，并保留其他未知字段', () => {
    expect(RECORDING_MANIFEST_SCHEMA.parse({ ...recording, future: { value: true } })).toEqual({
      ...recording,
      future: { value: true },
    });
  });
});
