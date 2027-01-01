import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { SPEECH_CLIENT_GRANT_SCHEMA, type CreateSpeechRunResponse } from '@pressay/contracts';
import { getServerEnv } from '../../config/env.js';
import type { AdmissionRequest, Credential } from '../../data-access/speech-admission.js';
import type { SpeechRunTicketLedger } from '../../data-access/speech-run-ticket.repository.js';
import { openPayload, sealPayload } from '../../platform/sealed-payload.js';

type Grant = NonNullable<CreateSpeechRunResponse['providerGrant']>;

// Reuse is specific to the tested endpoint and model. Changing parent keys
// or sessions makes previous ciphertext unreachable even during a rolling upgrade.
export function grantScope(
  userId: string,
  session: string,
  provider: string | undefined,
): string | undefined {
  if (provider !== 'bailian') return;
  const env = getServerEnv();
  const cohort = createHash('sha256').update(userId).digest().readUInt32BE(0) % 100;
  if (cohort >= env.DF_SPEECH_BAILIAN_REUSE_PERCENT) return;
  const slot = env.asrSlots.find((entry) => entry.provider === provider);
  if (slot?.model !== 'qwen-audio-3.0-asr-flash-streaming') return;
  return createHash('sha256')
    .update(
      JSON.stringify(['bailian-cn-v1', userId, session, slot.model, slot.apiKey, env.authSecret]),
    )
    .digest('hex');
}

export function bindGrant(scope: string, grant: Grant): Credential | undefined {
  if (
    grant.provider !== 'bailian' ||
    grant.region !== 'cn' ||
    grant.model !== 'qwen-audio-3.0-asr-flash-streaming' ||
    grant.websocketUrl !== 'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
  )
    return;
  const id = randomUUID();
  return {
    scope,
    id,
    expiresAt: Date.parse(grant.expiresAt),
    sealed: sealPayload('speech-grant:' + scope + ':' + id, grant),
  };
}

export function recoverGrant(credential: Credential): Grant {
  const grant = SPEECH_CLIENT_GRANT_SCHEMA.parse(
    openPayload('speech-grant:' + credential.scope + ':' + credential.id, credential.sealed),
  );
  if (Date.parse(grant.expiresAt) !== credential.expiresAt)
    throw new Error('Grant expiry mismatch');
  return grant;
}

export async function reserveTicket(ledger: SpeechRunTicketLedger, request: AdmissionRequest) {
  for (const backoff of [25, 50, 100, 200, 400, 800]) {
    const admission = await ledger.reserve(request);
    if (admission.kind !== 'wait') return admission;
    await delay(backoff);
  }
  return ledger.reserve(request);
}
