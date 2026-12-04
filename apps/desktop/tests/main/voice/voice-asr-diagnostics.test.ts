import { describe, expect, it } from 'vitest';

import { VoiceAsrDiagnostics } from '../../../src/main/voice/voice-asr-diagnostics.js';

describe('实时 ASR 诊断', () => {
  it('票据未到时文件路径接管，记为取票超时而不是 superseded', () => {
    const diagnostics = new VoiceAsrDiagnostics();
    diagnostics.reportRealtime('grant');
    diagnostics.reportRealtime(null, 'superseded');

    expect(diagnostics.freeze()).toMatchObject({
      realtimeAsrResult: 'timeout',
      realtimeAsrFailureStep: 'grant',
    });
  });

  it('实时已在进行时被文件路径接管，仍记为 superseded', () => {
    const diagnostics = new VoiceAsrDiagnostics();
    diagnostics.reportRealtime('grant');
    diagnostics.reportRealtime('prepare');
    diagnostics.reportRealtime('stream');
    diagnostics.reportRealtime(null, 'superseded');

    expect(diagnostics.freeze()).toMatchObject({
      realtimeAsrResult: 'superseded',
      realtimeAsrFailureStep: 'stream',
    });
  });

  it('取票失败的真实原因先记下，后到的文件接管不覆盖', () => {
    const diagnostics = new VoiceAsrDiagnostics();
    diagnostics.reportRealtime('grant');
    diagnostics.reportRealtime('grant', 'rejected');
    diagnostics.reportRealtime(null, 'superseded');

    expect(diagnostics.freeze()).toMatchObject({
      realtimeAsrResult: 'rejected',
      realtimeAsrFailureStep: 'grant',
    });
  });
});
