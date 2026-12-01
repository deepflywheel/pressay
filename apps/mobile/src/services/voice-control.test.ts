import { SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import { makeStopControlMessage } from './voice-control';

describe('voice control current wire contract', () => {
  it('stop 严格等于当前契约形状', () => {
    const message = makeStopControlMessage();

    expect(message).toEqual({ type: 'stop' });
    expect(Object.keys(message)).toEqual(['type']);
    expect(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.parse(message)).toEqual(message);
  });
});
