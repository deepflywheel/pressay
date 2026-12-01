import { randomUUID } from 'node:crypto';

import type { SpeechErrorCode } from '@deepflywheel/speech/client-node';
import type { ClientEventFailureReason, CreateClientEventBody } from '@pressay/contracts';
import { net } from 'electron';

import { APP_VERSION } from '../app-version.js';
import { accountStore } from '../account/account-store.js';
import { apiClient } from '../api/api-client.js';
import { authStore } from '../account/auth-store.js';
import { ownerEpoch } from '../storage/local-data.js';

/**
 * Unique sending interface for non-run events: Only sent after logging in, and only once per item.
 * Silently discard in case of offline, invalid credentials, or server rejection; do not queue offline, do not retry, and do not block the caller.
 * The event body is generated synchronously at the moment of calling, and its state does not change during the credential acquisition period.
 */
async function sendOnce(build: () => readonly CreateClientEventBody[]): Promise<void> {
  const guard = ownerEpoch.guard();
  try {
    const bodies = build();
    const token = await authStore.accessToken();
    if (!token || !guard.valid()) return;
    await Promise.all(bodies.map((body) => apiClient.recordClientEvent(token, body)));
  } catch {
    // Consistent with existing product events: Silently discarded in case of offline or invalid credentials, without retrying or affecting input.
  }
}

function envelope() {
  return {
    eventId: randomUUID(),
    platform: process.platform === 'win32' ? 'windows' : 'macos',
    clientVersion: APP_VERSION,
  } as const;
}

/** Do not block user operations; the uniqueness of the first use is guaranteed by the server-side account index, without creating local markers. */
export function recordAppActivity(
  source: 'formal_run' | 'practice_run' | 'foreground',
): Promise<void> {
  return sendOnce(() => {
    const firstRun = source === 'formal_run' && accountStore.preferences().onboardingCompleted;
    const names = firstRun ? (['app_active', 'first_run'] as const) : (['app_active'] as const);
    return names.map((name) => ({ ...envelope(), name }));
  });
}

/**
 * Reason code for real-time connection failure:
 * Only consider the structured error code and the current online status of the system; do not read the error description. Prioritize offline status, as the provider's error code is only a symptom at that time.
 */
export function speechConnectFailureReason(
  errorCode: SpeechErrorCode | undefined,
  online: boolean,
): ClientEventFailureReason {
  if (!online) return 'network_unavailable';
  switch (errorCode) {
    case 'connect_timeout':
      return 'timeout';
    case 'invalid_grant':
    case 'unauthorized':
      return 'authentication_failed';
    case 'rate_limited':
    case 'unavailable':
    case 'closed':
      return 'service_unavailable';
    default:
      return 'unknown';
  }
}

/** One provider connection attempt failed, with eventId unique for each attempt. Subsequent changes to providers or retries did not result in a rollback. */
export function recordSpeechConnectFailed(
  speechProvider: string,
  errorCode: SpeechErrorCode | undefined,
): Promise<void> {
  return sendOnce(() => [
    {
      ...envelope(),
      name: 'speech_connect_failed',
      speechProvider,
      reason: speechConnectFailureReason(errorCode, net.isOnline()),
    },
  ]);
}
