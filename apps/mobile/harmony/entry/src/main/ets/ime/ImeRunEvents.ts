/**
 * Product event send of the HarmonyOS IME (Android `PressayClientEventClient.send`): POST /api/v1/events, best
 * effort. Nothing is retried or queued (Android neither); a failure is only logged and never touches the run.
 */
import hilog from '@ohos.hilog';
import http from '@ohos.net.http';
import type { PressayStore } from '../pressay/PressayStore';
import { API_BASE_URL } from './ImeVoiceSession';

/**
 * Send one event body for `expectedOwnerId`. Gated like every other IME request: signed in as the same account,
 * with an access token and data-sending consent; otherwise nothing goes out. The IME does not refresh tokens, so a
 * 401 invalidates only the login that issued this event.
 */
export function sendClientEvent(
  store: PressayStore,
  clientHeader: string,
  expectedOwnerId: string | null,
  body: Record<string, unknown>,
): void {
  const name = String(body.name ?? '');
  try {
    const auth = store.authSnapshot();
    if (!expectedOwnerId || auth.ownerId !== expectedOwnerId || !auth.accessToken) return;
    if (!store.hasDataSendingConsent(expectedOwnerId)) return;
    const accessToken = auth.accessToken;
    const request = http.createHttp();
    request
      .request(`${API_BASE_URL}/api/v1/events`, {
        method: http.RequestMethod.POST,
        header: {
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
          Authorization: `Bearer ${auth.accessToken}`,
          'X-DF-Client': clientHeader,
        },
        extraData: JSON.stringify(body),
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 10_000,
        readTimeout: 15_000,
      })
      .then(
        (response) => {
          request.destroy();
          if (response.responseCode === 401) store.invalidateSession(accessToken, response.header);
          if (response.responseCode < 200 || response.responseCode >= 300)
            // The error body is the contract error (code plus the failing field paths), never event content: log
            // it so a rejection can be traced to its cause from hilog alone.
            hilog.warn(
              0x5052,
              'PressayIme',
              'product event %{public}s rejected: %{public}d %{public}s',
              name,
              response.responseCode,
              String(response.result ?? '').slice(0, 300),
            );
        },
        (error: Error) => {
          request.destroy();
          hilog.warn(
            0x5052,
            'PressayIme',
            'product event %{public}s not delivered: %{public}s',
            name,
            String(error?.message ?? error),
          );
        },
      );
  } catch (error) {
    hilog.warn(
      0x5052,
      'PressayIme',
      'product event %{public}s not sent: %{public}s',
      name,
      String((error as Error)?.message ?? error),
    );
  }
}
