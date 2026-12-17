import {
  CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA,
  DESKTOP_LOGIN_METHOD_SCHEMA,
  PREFERRED_SPEECH_PROVIDER_SCHEMA,
} from '@pressay/contracts';

import { getRuntimeProfile } from '../runtime/runtime-profile.js';
import { authStore } from '../account/auth-store.js';
import { hostGateway } from '../system/host-gateway.js';
import { resolveInterfaceLocale } from '../settings/settings-view.js';
import type { RegisterInvokeHandler } from './register.js';

export function registerAccountHandlers(
  handle: RegisterInvokeHandler,
  onSignedIn?: () => void,
): void {
  handle('auth:get-state', () => authStore.snapshot());
  handle('auth:cancel-login', () => authStore.cancelLogin());
  handle('auth:request-login-code', (_event, email: unknown) => {
    const request = CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA.safeParse({
      body: { email, locale: resolveInterfaceLocale() },
    });
    if (!request.success || !request.data.body.locale)
      return { ok: false as const, message: { key: 'auth.invalid_email' as const } };
    return authStore.requestLoginCode(request.data.body.email, request.data.body.locale);
  });
  handle('auth:verify-login-code', async (event, code: unknown) => {
    if (typeof code !== 'string' || !/^\d{6}$/u.test(code))
      return { ok: false as const, message: { key: 'error.otp_invalid' as const } };
    const result = await authStore.verifyLoginCode(code, () => !event.sender.isDestroyed());
    if (result.ok && authStore.isSignedIn) onSignedIn?.();
    return result;
  });
  handle('auth:start-browser', async (_event, value: unknown) => {
    const method = DESKTOP_LOGIN_METHOD_SCHEMA.safeParse(value);
    if (!method.success) return { ok: false };
    const profile = getRuntimeProfile();
    const protocol = profile.deepLinkProtocol ?? (profile.kind === 'e2e' ? 'pressay-e2e' : null);
    if (!protocol) return { ok: false };
    const origin = profile.kind === 'production' ? 'https://pressay.ai' : 'http://127.0.0.1:10041';
    try {
      await authStore.startBrowserLogin(
        resolveInterfaceLocale(),
        origin,
        protocol,
        (url) => hostGateway.openExternal(url),
        method.data,
      );
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });
  // Clearing the area (voiding the in-transit run, destroying the account content window, clearing the Electron session artifacts) and navigating to the login page
  // Handled by wireAuthNavigation in index.ts: 401 failure initiated by the server and user's own exit
  // From now on, we will follow the same path, no longer each doing their own thing.
  handle('auth:sign-out', () => authStore.signOut());
  // Cleanup of account-level data is performed in authStore, and the entire directory is deleted after confirmation by the server.
  handle('auth:get-local-cleanup', () => authStore.localCleanupStatus);
  handle('auth:retry-local-cleanup', () => authStore.retryLocalCleanup());
  handle('auth:deletion-auth', (_event, method: unknown, code: unknown) => {
    if (
      method !== 'options' &&
      method !== 'cancel' &&
      method !== 'google' &&
      method !== 'apple' &&
      method !== 'email_otp'
    )
      return null;
    return authStore.deletionAuth(
      method,
      typeof code === 'string' ? code : '',
      resolveInterfaceLocale(),
      getRuntimeProfile().deepLinkProtocol ?? '',
      (url) => hostGateway.openExternal(url),
    );
  });
  handle('auth:request-deletion-code', () =>
    authStore.requestDeletionCode(resolveInterfaceLocale()),
  );
  handle('auth:delete-account', (_event, code: unknown) =>
    typeof code === 'string' && /^[a-zA-Z0-9_-]{43}$/u.test(code)
      ? authStore.deleteAccount(code)
      : { ok: false as const, message: { key: 'error.otp_invalid' as const } },
  );
  handle('auth:update-speech-provider', (_event, rawProvider: unknown) => {
    // Auto or opaque provider ID; whether to enable it is ultimately decided by the server. If it fails, the action should be returned to the interface.
    const provider = PREFERRED_SPEECH_PROVIDER_SCHEMA.parse(rawProvider);
    return authStore.updatePreferences({ speechProvider: provider });
  });
  // E2E session is a local fixture, and it cannot be affected by the fact that the server is listening on the development machine and returning a 401 status code.
  // Clear the fixture session as if it were a real expired session; the tested Profile directory is determined to be empty.
  handle('speech:get-providers', () =>
    getRuntimeProfile().kind === 'e2e' ? null : authStore.speechProviders(),
  );
}
