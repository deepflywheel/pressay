export function validateFeedbackMessage(draft: string, limit: number) {
  const message = draft.trim();
  return { message, tooLong: message.length > limit };
}

export function feedbackAudioSize(bytes: number, limit: number): number | null {
  return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= limit ? bytes : null;
}

/** Each attempt uses the form's original id. Only creation errors can mean the text was lost. */
export async function deliverHistoryFeedback<Grant>(steps: {
  current(): boolean;
  wantsAudio: boolean;
  audioBytes: number | null;
  create(): Promise<Grant | null>;
  upload(grant: Grant): Promise<boolean>;
  confirm(): Promise<boolean>;
}): Promise<'sent' | 'audio_failed' | 'aborted'> {
  if (!steps.current()) return 'aborted';
  let grant: Grant | null;
  try {
    grant = await steps.create();
  } catch (error) {
    if (!steps.current()) return 'aborted';
    throw error;
  }
  if (!steps.current()) return 'aborted';
  if (!steps.wantsAudio) return 'sent';
  if (steps.audioBytes === null) return 'audio_failed';
  try {
    // A missing grant can mean a lost confirmation receipt or unavailable storage.
    if (grant !== null && !(await steps.upload(grant))) return 'audio_failed';
    if (!steps.current()) return 'aborted';
    const confirmed = await steps.confirm();
    if (!steps.current()) return 'aborted';
    return confirmed ? 'sent' : 'audio_failed';
  } catch {
    return steps.current() ? 'audio_failed' : 'aborted';
  }
}
