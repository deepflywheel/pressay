/** File names and durations (ms) of three task reminder sounds. */
export const FEEDBACK_SOUND_DURATIONS: Readonly<Record<string, number>>;
/** Deterministic synthesized receipt sound (48 kHz, stereo, 16-bit PCM). */
export function synthesizeFeedbackSound(name: string): Buffer;
