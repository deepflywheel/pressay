import { CREATE_SPEECH_RUN_RESPONSE_SCHEMA } from '@pressay/contracts';
import { ApiError, keyboardVoiceFailureMessage } from './api-error';

/** Only activated by the offline fixture of the Simulator; does not replace the production ticket loader. */
export function createTicketLifecycleQaProbe(baseUrl?: string) {
  if (!baseUrl || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(baseUrl)) return null;
  if (Number(baseUrl.split(':').at(-1)) > 65535) return null;
  const states: string[] = [];
  let warmSyncs = 0;
  const report = async (payload: object) => {
    await fetch(`${baseUrl}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  };
  return {
    recordWarmSync() {
      void report({ warmSyncs: ++warmSyncs }).catch(() => undefined);
    },
    recordState(state: string) {
      states.push(state);
      void report({ states: [...states] }).catch(() => undefined);
    },
    async loadTicket() {
      const response = await fetch(`${baseUrl}/tickets`, { method: 'POST' });
      const body: unknown = await response.json();
      if (!response.ok) {
        const code =
          typeof body === 'object' && body !== null && 'code' in body ? String(body.code) : null;
        const error = new ApiError('ticket lifecycle fixture rejected', response.status, code);
        await report({
          code,
          status: response.status,
          message: keyboardVoiceFailureMessage(error),
        });
        throw error;
      }
      return CREATE_SPEECH_RUN_RESPONSE_SCHEMA.parse(body);
    },
  };
}
