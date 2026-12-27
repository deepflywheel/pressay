import { SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA } from '@pressay/contracts';
import { expect, it } from 'vitest';
import { transcriptMessage } from '../src/transcript-message.js';

it.each(['transcript_partial', 'transcript_final'] as const)(
  'projects %s before serialization',
  (type) => {
    const fields = { text: 'Hello', startMs: 0, endMs: 500 };
    const event = {
      ...fields,
      language: 'en',
      type: 'local',
      sequence: 1,
      runId: 'local',
      metadata: {},
    };
    const message = transcriptMessage(type, event);
    expect(message).toStrictEqual({
      type,
      ...fields,
      ...(type === 'transcript_final' ? { language: 'en' } : {}),
    });
    expect(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.parse(JSON.parse(JSON.stringify(message)))).toEqual(
      message,
    );
    expect(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({ ...message, sequence: 1 }).success).toBe(
      false,
    );
    expect(transcriptMessage(type, { text: fields.text })).toStrictEqual({
      type,
      text: fields.text,
    });
  },
);
