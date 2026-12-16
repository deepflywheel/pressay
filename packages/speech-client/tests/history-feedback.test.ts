import { expect, it, vi } from 'vitest';
import { deliverHistoryFeedback, feedbackAudioSize } from '../src/history-feedback.js';

it.each([0, -1, 101, NaN, 0.5])(
  'reports unreadable or oversized audio after saving text (%s)',
  async (bytes) => {
    const create = vi.fn(async () => null);
    const upload = vi.fn(),
      confirm = vi.fn();
    expect(
      await deliverHistoryFeedback({
        current: () => true,
        wantsAudio: true,
        audioBytes: feedbackAudioSize(bytes, 100),
        create,
        upload,
        confirm,
      }),
    ).toBe('audio_failed');
    expect(create).toHaveBeenCalledOnce();
    expect(upload).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  },
);
