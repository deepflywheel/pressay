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

  it('记录本 run 自己发出的取票等待与请求次数，只取第一次', () => {
    const diagnostics = new VoiceAsrDiagnostics();
    expect(diagnostics.freeze()).not.toHaveProperty('realtimeGrantWaitMs');

    const run = new VoiceAsrDiagnostics();
    run.reportGrantWait({ attempts: 2, elapsedMs: 2_812.4 });
    run.reportGrantWait({ attempts: 1, elapsedMs: 300 });

    expect(run.freeze()).toMatchObject({ realtimeGrantWaitMs: 2_812, realtimeGrantAttempts: 2 });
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
