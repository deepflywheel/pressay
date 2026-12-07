import { describe, expect, it } from 'vitest';
import { code, read } from '../support/mobile-source';

/**
 * A run confirmed silent returns to standby without leaving history (delivery "abort and empty result", acceptance
 * D8). The shared RecordingSession covers the main apps; these checks keep the native keyboards from marking the
 * recording `noSpeech` and leaving it in History as "Audio is silent.".
 */
describe('confirmed silent keyboard runs leave no recording', () => {
  it('HarmonyOS: every no-speech ending removes the local recording', () => {
    const session = code(read('harmony/entry/src/main/ets/ime/ImeVoiceSession.ts'));
    const discard = session.slice(
      session.indexOf('private discardSilentRecording(): void {'),
      session.indexOf('/** Sealed as complete'),
    );

    expect(discard).toContain('this.sealRecording(true, { noSpeech: true });');
    expect(discard).toContain('this.recording.store.remove(recorder.ownerId, recorder.id);');
    // Only the discard helper still seals a recording as silent.
    expect(session.match(/noSpeech: true/gu)).toHaveLength(1);
    // Realtime no_speech_detected, realtime failure after an empty file attempt, and an empty file result.
    expect(session.match(/this\.discardSilentRecording\(\)/gu)).toHaveLength(3);
    expect(session).toContain("if (outcome === 'no_speech') this.discardSilentRecording();");
  });

  it('Android: the empty terminal state removes the recording instead of marking it silent', () => {
    const voice = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayVoiceClient.kt'),
    );
    const complete = voice.slice(
      voice.indexOf('private fun completeEmpty() {'),
      voice.indexOf('transitionCancelledToIdle()', voice.indexOf('private fun completeEmpty() {')),
    );

    expect(complete).toContain('discardSilentRecording()');
    expect(voice).not.toContain('put("noSpeech", true)');
    const discard = voice.slice(voice.indexOf('private fun discardSilentRecording() {'));
    // Abandon a granted file task before the removal, so a lost report keeps its cleanup intent.
    expect(discard.indexOf('fileRecovery.abandon(id, auth)')).toBeGreaterThan(-1);
    expect(discard.indexOf('fileRecovery.abandon(id, auth)')).toBeLessThan(
      discard.indexOf('recordings.removeLater(id)'),
    );
  });
});
