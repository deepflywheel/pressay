import { deletionAuthorizationUrl } from '@pressay/contracts';
import { createHash, randomBytes } from 'node:crypto';
import type { DeletionAuthBody, DeletionAuthResponse } from '@pressay/contracts';
import { createBrowserLogin } from './browser-login.js';
import {
  avatarDataUri,
  LEGAL_VERSION,
  PRIVACY_VERSION,
  type LegalAcceptance,
  type CreateAuthSessionResponse,
  type FeedbackCapabilities,
} from '@pressay/contracts';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, rmSync } from 'node:fs';

import {
  type AuthUser,
  type GetSpeechProvidersResponse,
  type MyPreferences,
  type UsageQuota,
  type CommerceEntitlement,
  type DesktopLoginMethod,
  type DisplayLocale,
} from '@pressay/contracts';
import {
  AUTH_FILE_SCHEMA,
  LOCAL_FILE,
  type AuthFile,
  type OwnerGuard,
} from '@pressay/local-storage';

import type { AlertMessage } from '../../shared/alerts.js';

import { accountStore, type PreferencesPatch } from './account-store.js';
import { apiClient, type ApiFailure } from '../api/api-client.js';
import { openAuthPayload, sealAuthPayload } from './auth-sealing.js';
import { deviceFilePath, localData, ownerEpoch, writeBytesAtomic } from '../storage/local-data.js';
import { reportApiDefect } from '../api/client-action.js';
import { logger } from '../diagnostics/logger.js';
import { apiErrorMessageKey } from '../../shared/i18n.js';
import type {
  AccountStats,
  ApiFailureAction,
  EmailLoginResult,
  LocalCleanupStatus,
} from '../../shared/ipc-contract.js';

/**
 * Login status.
 *
 * Token exists only in the main process: The rendering layer always obtains snapshots without tokens through IPC.
 *
 * **Keychain that doesn't disappear.** Once used the safeStorage of Electron, the cost was: macOS
 * The access rights for Keychain entries are tied to the code signature, and the user must enter the login password for authorization whenever the signature changes.
 * And the signature will change—the development build and the official package are not the same identity. Changing the certificate and the team will also result in changes.
 * So when the user launches the application, they are greeted with a system password box that they cannot understand at all.
 *
 * This deal is not profitable, even negative.
 * The protected value is a **revocable, time-limited** session token, not a password.
 * - The Keychain only blocks the situation where "another process under the same user passively reads files".
 *   And that process usually has other ways as well;
 * A password field that users cannot understand, effectively training them to enter login passwords into any similar field.
 *
 * Current practice: Ordinary JSON files with 0600 permissions on macOS, and files with DPAPI encryption of the same name on Windows
 * (see auth-sealing.ts). Honest, predictable, and non-disturbing.
 * The real backup is on the server side—sessions have a TTL, allowing users to invalidate them on any device.
 *
 * The sole source of truth regarding login status or who owns the local data: Restoration and login are tied to the account directory, logging out unlinks it.
 * After confirmation on the server, the entire directory is deleted.
 *
 * `auth.json` Only applicable to `{session, userId}` (Contract `AUTH_FILE_SCHEMA`): Identities and preferences for the account directory
 * `account.json` (account-store), this file is overwritten only due to login, renewal, or logout operations.
 * Preferred PATCH is being issued here: locally modify the account-store cache. Patches that fail will remain there.
 * Start synchronization and retransmit when returning to the foreground.
 */
type PersistedAuth = AuthFile;

/**
 * Reason for session termination. The prompt center will decide based on this whether to say "Login has expired" or not.
 * Only when the server rejects the session is it considered invalid; it also invalidates when the user exits manually or the account is deleted.
 * Should not be informed that "login is invalid" and advised to "relogin to continue using".
 */
export type SignOutReason = 'sign-out' | 'deleted' | 'invalidated';

export interface AuthSnapshot {
  readonly avatarUri?: string;
  readonly user: AuthUser | null;
  readonly preferences: MyPreferences | null;
  readonly signedIn: boolean;
  readonly quota: UsageQuota | null;
  readonly quotaBackupEnabled: boolean;
  readonly stats: AccountStats | null;
  readonly entitlement: CommerceEntitlement | null;
  /** Feedback capability is updated only upon successful `GET /v1/me` update; null if not obtained, historical rows do not display entry. */
  readonly feedbackCapabilities: FeedbackCapabilities | null;
}

export type PreferencesPushResult =
  | { ok: true }
  | { ok: false; message: AlertMessage; action: ApiFailureAction };

/**
 * Website diversion after ticket exchange.
 *
 * `conflict` No silent switch: The session has been switched, but whether it is saved or not is decided by the user in a confirmation box.
 * During this period, it only exists in memory. It decides to exist or not after choosing either `resolveHandoff`.
 */
export type HandoffOutcome =
  | { readonly kind: 'signed-in' }
  | { readonly kind: 'same-account' }
  | {
      readonly kind: 'conflict';
      readonly current: string;
      readonly incoming: string;
      readonly handoffId: number;
    }
  | { readonly kind: 'invalid' };

/** Failure of the session maintenance request fault class: The status code and error code are security scalars, and the diagnostic text is not recorded. */
function logSessionFailure(eventName: string, failure: ApiFailure): void {
  logger.event('warn', {
    eventName,
    attrs: {
      'http.response.status_code': failure.status,
      ...(failure.code ? { 'error.code': failure.code } : {}),
      'client.action': failure.action,
    },
  });
}

class AuthStore extends EventEmitter {
  private state: PersistedAuth | null = null;
  private loginGeneration = 0;
  private fileCapability = false;
  get speechFilesEnabled(): boolean {
    return this.isSignedIn && this.fileCapability;
  }
  private feedbackCapability: FeedbackCapabilities | null = null;
  /** Feedback capability of the current account; null for unlogged or not distributed accounts. */
  get feedbackCapabilities(): FeedbackCapabilities | null {
    return this.isSignedIn ? this.feedbackCapability : null;
  }
  private browser = createBrowserLogin({
    open: (url) => this.openBrowser(url),
    redeem: async (ticket, verifier) => {
      const result = await apiClient.redeemHandoffTicket(ticket, verifier);
      if (!result.ok) throw new Error('Browser login failed');
      return result.data;
    },
    accept: (data) => this.acceptLogin(data),
    discard: (data) => this.discardSession(data.session.accessToken),
    now: Date.now,
  });
  private openBrowser: (url: string) => Promise<unknown> = async () => {};

  private emailLogin: {
    challengeToken: string;
    legalAcceptance: LegalAcceptance;
    verifying: boolean;
  } | null = null;

  cancelLogin(): void {
    this.loginGeneration++;
    this.browser.cancel();
    this.emailLogin = null;
  }

  async requestLoginCode(email: string, locale: DisplayLocale): Promise<EmailLoginResult> {
    if (this.state) return { ok: false, message: { key: 'auth.browser_failed' } };
    this.cancelLogin();
    const generation = this.loginGeneration;
    const result = await apiClient.requestEmailCode(email, locale, 'login');
    if (generation !== this.loginGeneration || this.state)
      return { ok: false, message: { key: 'auth.browser_failed' } };
    if (!result.ok)
      return { ok: false, message: { key: apiErrorMessageKey(result) }, action: result.action };
    this.emailLogin = {
      challengeToken: result.data.challengeToken,
      legalAcceptance: { termsVersion: LEGAL_VERSION, privacyVersion: PRIVACY_VERSION, locale },
      verifying: false,
    };
    return { ok: true };
  }

  async verifyLoginCode(code: string, isCallerActive = () => true): Promise<EmailLoginResult> {
    const current = this.emailLogin;
    if (!current || this.state || current.verifying) {
      return { ok: false, message: { key: 'error.otp_expired' }, action: 'restart_flow' };
    }
    current.verifying = true;
    try {
      const result = await apiClient.signInWithEmail(
        current.challengeToken,
        code,
        current.legalAcceptance,
      );
      if (this.emailLogin !== current || this.state || !isCallerActive()) {
        if (this.emailLogin === current) this.emailLogin = null;
        if (result.ok) await this.discardSession(result.data.session.accessToken);
        return { ok: false, message: { key: 'auth.browser_failed' } };
      }
      if (!result.ok) {
        if (result.action === 'restart_flow') this.emailLogin = null;
        return { ok: false, message: { key: apiErrorMessageKey(result) }, action: result.action };
      }
      this.emailLogin = null;
      this.acceptLogin(result.data);
      if (!(await this.syncLoginSession())) {
        return { ok: false, message: { key: 'auth.browser_failed' }, action: 'restart_flow' };
      }
      return { ok: true };
    } finally {
      current.verifying = false;
    }
  }
  async startBrowserLogin(
    locale: DisplayLocale,
    origin: string,
    protocol: string,
    open: (url: string) => Promise<unknown>,
    method?: DesktopLoginMethod,
  ): Promise<void> {
    if (this.state) return;
    this.cancelLogin();
    this.openBrowser = open;
    await this.browser.start(origin, protocol, locale, method);
  }
  async receiveBrowserLogin(url: string): Promise<boolean | 'ignored'> {
    const generation = this.loginGeneration;
    if (this.deletionCallback?.(url)) return false;
    const accepted = await this.browser.receive(url);
    if (accepted === 'ignored') return accepted;
    if (accepted && this.isSignedIn && generation === this.loginGeneration) await this.syncUser();
    return accepted && this.isSignedIn && generation === this.loginGeneration;
  }

  private acceptLogin(data: CreateAuthSessionResponse): boolean {
    const persisted = this.persist({ session: data.session, userId: data.user.id });
    accountStore.seedIdentity(data.user);
    this.emit('changed', this.snapshot());
    return persisted;
  }

  /**
   * A user-ruled conversation about staying or leaving; at most one at a time, the new one takes precedence over the old one.
   * `id` Bind the rulings to the handover shown in the confirmation box: After being replaced, the rulings from the old confirmation box will be invalidated.
   */
  private pendingHandoff: { readonly id: number; readonly data: CreateAuthSessionResponse } | null =
    null;
  private handoffSequence = 0;

  /** Eliminate unnecessary sessions; the server no longer recognizes them (reauthenticates), which is exactly what we want, so it's not considered a failure. */
  private async discardSession(token: string): Promise<void> {
    const result = await apiClient.signOut(token);
    if (!result.ok && result.action !== 'reauth')
      logSessionFailure('auth.handoff.discard_failed', result);
  }

  private discardPendingHandoff(): void {
    const pending = this.pendingHandoff;
    this.pendingHandoff = null;
    if (pending) void this.discardSession(pending.data.session.accessToken);
  }

  /** A rejection or account change during the initial refresh invalidates the login result. */
  private async syncLoginSession(): Promise<boolean> {
    const guard = ownerEpoch.guard();
    await this.syncUser();
    return this.isSignedIn && guard.valid();
  }

  /**
   * Website ticket activation: Exchange first, then distribute.
   * Log in without authentication; only new sessions of the same account are revoked and refreshed /v1/me; another account is sent to a confirmation box, without silently switching.
   * The absence, expiration, or redemption of the ticket is the same for the local device: the login state remains unchanged, and the user is only informed to focus on the website.
   */
  async receiveHandoff(ticket: string): Promise<HandoffOutcome> {
    const generation = this.loginGeneration;
    const result = await apiClient.redeemHandoffTicket(ticket);
    if (generation !== this.loginGeneration) {
      if (result.ok) await this.discardSession(result.data.session.accessToken);
      return { kind: 'invalid' };
    }
    if (!result.ok) {
      if (result.action !== 'network') logSessionFailure('auth.handoff.redeem_failed', result);
      return { kind: 'invalid' };
    }
    const data = result.data;
    this.discardPendingHandoff();
    if (!this.state) {
      this.cancelLogin();
      this.acceptLogin(data);
      return { kind: (await this.syncLoginSession()) ? 'signed-in' : 'invalid' };
    }
    if (this.state.userId === data.user.id) {
      void this.discardSession(data.session.accessToken);
      return { kind: (await this.syncLoginSession()) ? 'same-account' : 'invalid' };
    }
    const handoffId = ++this.handoffSequence;
    this.pendingHandoff = { id: handoffId, data };
    return {
      kind: 'conflict',
      current: accountStore.user()?.email ?? '',
      incoming: data.user.email,
      handoffId,
    };
  }

  /**
   * The decisions made in the confirmation box only apply to that specific transfer referred to by `handoffId`. `keep` will terminate the invoked session, but nothing will change on this device.
   * `switch` Perform existing logouts (revoke old sessions, clear cache, unbind), and return the sessions pending termination to the caller. The cache clearing is asynchronous.
   * The landing should be executed by `adoptHandoff` after it is completed. This handover has been replaced by a new one or has been ruled as null: do nothing and return null.
   */
  async resolveHandoff(
    decision: 'switch' | 'keep',
    handoffId: number,
  ): Promise<CreateAuthSessionResponse | null> {
    const pending = this.pendingHandoff;
    if (!pending || pending.id !== handoffId) return null;
    this.pendingHandoff = null;
    if (decision === 'keep') {
      await this.discardSession(pending.data.session.accessToken);
      return null;
    }
    await this.signOut();
    return pending.data;
  }

  /** After clearing the area, log in to invoke the session; if there is already another login recorded during this process, the invoked session will be invalidated rather than overwriting it. */
  async adoptHandoff(data: CreateAuthSessionResponse): Promise<boolean> {
    if (this.state) {
      await this.discardSession(data.session.accessToken);
      return false;
    }
    this.cancelLogin();
    this.acceptLogin(data);
    return this.syncLoginSession();
  }

  /**
   * The fact that the last local session has ended.
   *
   * `changed` The parameters of the event are only instant notifications. They cannot be obtained when the user turns off the prompt and presses the voice shortcut key again.
   * Stored in the store, the status prompt can be re-derived from the snapshot, rather than relying on an event that happens to still be on the stack.
   */
  private lastSignOutReason: SignOutReason | null = null;
  private avatar: { version: string; id: string; uri: string } | null = null;
  private quota: UsageQuota | null = null;
  private stats: AccountStats | null = null;
  private entitlement: CommerceEntitlement | null = null;
  /**
   * Pending confirmation of deletion challenge. Only resides in the main process memory, bound to the account during code generation:
   * Changing the account or logging out will void the operation, and the renderer will never receive this token.
   */
  private pendingDeletionChallenge: {
    readonly handle?: string;
    readonly userId: string;
    readonly challengeToken: string;
  } | null = null;
  private readonly pendingLocalDeletions = new Set<string>();
  private cleanupStatus: LocalCleanupStatus = 'clear';
  private preferenceRevision = 0;
  private nextMeRead = 0;
  private latestAppliedMeRead = 0;
  private pushInFlight: Promise<PreferencesPushResult> | null = null;

  private get filePath(): string {
    return deviceFilePath(LOCAL_FILE.auth);
  }

  restore(): void {
    this.restoreSession();
    this.retryLocalCleanup();
  }

  private restoreSession(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const parsed = AUTH_FILE_SCHEMA.safeParse(
        openAuthPayload(readFileSync(this.filePath, 'utf8')),
      );
      // Structural mismatch or seal cannot be broken: discard and go back to the unlogged state, rather than continuing with a half-understood object.
      // Secrets files are not isolated: Sessions can be reacquired. Isolating the copies only results in keeping one plain-text token.
      if (parsed.success) {
        this.stats = null;
        this.state = parsed.data;
        this.lastSignOutReason = null;
        localData.bind(parsed.data.userId);
      } else this.clearPersisted();
    } catch {
      try {
        this.clearPersisted();
      } catch {
        logger.event('warn', { eventName: 'auth.persist.clear_failed' });
      }
    }
  }

  snapshot(): AuthSnapshot {
    const signedIn = this.state !== null;
    const user = signedIn ? accountStore.user() : null;
    const avatar = this.avatar;

    return {
      user,
      ...(avatar && avatar.id === user?.id && avatar.version === user.avatarVersion
        ? { avatarUri: avatar.uri }
        : {}),
      preferences: signedIn ? accountStore.preferences() : null,
      signedIn,
      quota: this.quota,
      quotaBackupEnabled: this.speechFilesEnabled,
      stats: this.stats,
      entitlement: this.entitlement,
      feedbackCapabilities: this.feedbackCapabilities,
    };
  }

  get isSignedIn(): boolean {
    return this.state !== null;
  }

  get signOutReason(): SignOutReason | null {
    return this.lastSignOutReason;
  }

  /** Retrieve the current credential; automatically slide the window during server-side authentication. Reject requests locally based on the expiresAt value at the time of issuance. */
  async accessToken(): Promise<string | null> {
    return (await this.accessTokenSnapshot())?.token ?? null;
  }

  /**
   * Same-origin snapshot: owner and token
   * From the same memory state read. When the caller reads the owner and token separately, the account can be switched between the two reads.
   * The paths that require owner recheck before going online must use this snapshot, and no longer can be retrieved individually.
   */
  async accessTokenSnapshot(): Promise<{ token: string; userId: string } | null> {
    if (!this.state) return null;

    const state = this.state;
    return { token: state.session.accessToken, userId: state.userId };
  }

  /**
   * Action distribution when the session maintenance request fails: `reauth` is the only action that will change the local login state;
   * Defects are logged as errors in the devlog; faults only leave warning traces, and nothing is done when the network is disconnected.
   */
  private act(eventName: string, failure: ApiFailure, token: string): void {
    switch (failure.action) {
      case 'reauth':
        this.invalidateSession(token);
        return;
      case 'report_defect':
        reportApiDefect(eventName, failure);
        return;
      case 'network':
        return;
      default:
        logSessionFailure(eventName, failure);
    }
  }

  /**
   * Update the latest account aggregation: Identity and preferences are written into `account.json`, while usage, statistics, and rights are only retained as memory snapshots.
   * Failure does not affect the local login status. The previously missed preference patches will be resent later—the resend does not include this pull.
   * With success as a prerequisite, the two requests are independent of each other.
   */
  async syncUser(): Promise<void> {
    // Reply receipt guardian: Capture the owner level at the moment the request is initiated.
    // It can't prevent the same account from logging out and logging in again with the naked ownerId. The owner of the old receipt happens to be the same as the new owner.
    // The old /v1/me will be overwritten with the newly loaded account.json. Session renewal will not be advanced, and will not be affected.
    const guard = ownerEpoch.guard();
    const token = await this.accessToken();
    if (!token || !guard.valid() || this.state?.session.accessToken !== token) return;
    const revision = this.preferenceRevision;
    const read = ++this.nextMeRead;
    const result = await apiClient.me(token);
    // During the pull period, if the owner changes (logout, account change, relogin with the same account), the entire receipt becomes invalid.
    // The failed branch no longer takes action—a delayed 401 cannot void the session of the new owner.
    if (!guard.valid()) return;
    if (result.ok) {
      if (read < this.latestAppliedMeRead) return;
      this.latestAppliedMeRead = read;
      this.fileCapability = result.data.speechFileCapabilities?.enabled === true;
      this.feedbackCapability = result.data.feedbackCapabilities ?? null;
      this.quota = result.data.quota;
      this.stats = result.data.stats;
      this.entitlement = result.data.entitlement;
      // A concurrent PATCH can clear the pending overlay before this older snapshot arrives.
      // Keep its confirmed preferences while still accepting the rest of the account response.
      const preferences =
        revision === this.preferenceRevision
          ? result.data.preferences
          : accountStore.storedPreferences();
      if (preferences)
        accountStore.applyMe(result.data.user, preferences, result.data.encryptionPublicKey);
      this.emit('changed', this.snapshot());
      const { id, avatarVersion } = result.data.user;
      if (!avatarVersion) this.avatar = null;
      else if (this.avatar?.version !== avatarVersion || this.avatar.id !== id) {
        void apiClient.avatar(token).then((image) => {
          if (!guard.valid() || accountStore.user()?.avatarVersion !== avatarVersion) return;
          if (!image.ok) {
            if (image.action === 'reauth') this.invalidateSession(token);
            return;
          }
          this.avatar = { id, version: avatarVersion, uri: avatarDataUri(image.data) };
          this.emit('changed', this.snapshot());
        });
      }
      // Only if /me is successful will the message be sent; quotas are differentiated between fresh snapshots and old local states.
      this.emit('quota-refreshed', this.quota);
      void this.pushPendingPreferences();
      return;
    }
    this.act('auth.me.sync.failed', result, token);
    // Restart re-sending does not assume success with GET /v1/me: Both requests are independent of each other.
    // Pull failed (network, 5xx) should not deduct the already queued preference patches. Exceptions include session expiration.
    // The act has been logged out due to reauth, and there are no sessions available for patches.
    if (result.action !== 'reauth') void this.pushPendingPreferences();
  }

  /** Re-send unconfirmed preference patches when returning to the foreground; do nothing if no patches are available. */
  flushPendingPreferences(): Promise<void> {
    return this.pushPendingPreferences().then(() => undefined);
  }

  /**
   * Modify account preferences: Write the local cache first and apply it immediately, then perform a PATCH; if it fails, leave the patch in the cache until a reissue is possible.
   * Unlogged, no preferences to change.
   */
  async updatePreferences(patch: PreferencesPatch): Promise<PreferencesPushResult> {
    if (!this.state) {
      return { ok: false, message: { key: 'error.unauthorized' }, action: 'reauth' };
    }
    if (Object.keys(patch).length === 0) return { ok: true };
    accountStore.applyLocalPatch(patch);
    this.emit('changed', this.snapshot());
    return this.pushPendingPreferences();
  }

  /** A previous receipt cannot confirm changes made while its request was in flight. */
  private pushPendingPreferences(): Promise<PreferencesPushResult> {
    if (this.pushInFlight) {
      const guard = ownerEpoch.guard();
      return this.pushInFlight.then((result) =>
        result.ok && guard.valid() ? this.pushPendingPreferences() : result,
      );
    }
    const pending = accountStore.pendingPatch();
    if (!pending) return Promise.resolve({ ok: true });
    this.pushInFlight = this.pushPatch(pending).finally(() => {
      this.pushInFlight = null;
    });
    return this.pushInFlight;
  }

  private async pushPatch(patch: PreferencesPatch): Promise<PreferencesPushResult> {
    // Same guard as syncUser: Only when compared to bare ownerId, the old PATCH receipt will still be stored after re-login with the same account
    // The newly loaded account.json has applied patchReceipt to override preferences and cleared patches. It's a tough challenge.
    const guard = ownerEpoch.guard();
    const token = await this.accessToken();
    if (!token || !guard.valid() || this.state?.session.accessToken !== token) {
      return { ok: false, message: { key: 'error.unauthorized' }, action: 'reauth' };
    }
    const result = await apiClient.updatePreferences(token, patch);
    if (!guard.valid()) return { ok: true };
    if (!result.ok) {
      this.act('auth.preferences.update.failed', result, token);
      // No network connection, session invalidated, try again later: Save the patch for use when a valid session is available next time.
      // Rest of cases (server rejects this patch, if the provider is not enabled, 409): discard the patch and re-pull /v1/me, revert to the server-side view locally.
      // The rendering layer re-fetchs the provider directory with the same action, and the user retries only after obtaining new facts on both sides.
      if (
        result.action !== 'network' &&
        result.action !== 'reauth' &&
        result.action !== 'retry_later'
      ) {
        accountStore.discardPendingPatch();
        await this.syncUser();
      }
      return { ok: false, message: { key: apiErrorMessageKey(result) }, action: result.action };
    }
    this.preferenceRevision++;
    accountStore.applyPatchReceipt(patch, result.data);
    this.emit('changed', this.snapshot());
    return { ok: true };
  }

  async signOut(): Promise<void> {
    this.cancelLogin();
    this.discardPendingHandoff();
    const guard = ownerEpoch.guard();
    const token = this.state?.session.accessToken;
    if (token) {
      // Local clearance does not depend on server results, but failure cannot be silent: The token will remain valid on the server until it expires.
      // The server no longer recognizes this token (reauth), which is exactly what we want after logging out; it's not a failure.
      const result = await apiClient.signOut(token);
      if (!guard.valid() || this.state?.session.accessToken !== token) return;
      if (!result.ok && result.action !== 'reauth')
        this.act('auth.session.sign_out.failed', result, token);
    }
    this.signOutLocally('sign-out');
  }

  /** Keep deletion callbacks separate from browser sign-in. */
  private deletionCallback: ((url: string | null) => boolean) | null = null;
  private deletionGeneration = 0;
  async deletionAuth(
    method: 'options' | 'apple' | 'google' | 'email_otp' | 'cancel',
    code: string,
    locale: DisplayLocale,
    protocol: string,
    open: (url: string) => Promise<unknown>,
  ): Promise<DeletionAuthResponse | null> {
    const generation = ++this.deletionGeneration;
    this.deletionCallback?.(null);
    if (method === 'cancel') {
      this.pendingDeletionChallenge = null;
      return null;
    }
    const guard = ownerEpoch.guard();
    const session = await this.accessTokenSnapshot();
    const active = () => guard.valid() && generation === this.deletionGeneration;
    if (!session || !active()) return null;
    const call = async (body: DeletionAuthBody) => {
      const result = await apiClient.deletionAuth(session.token, body);
      if (!active()) return null;
      if (!result.ok) {
        this.act('auth.me.deletion_challenge.failed', result, session.token);
        return null;
      }
      return result.data;
    };
    let result: DeletionAuthResponse | null;
    if (method === 'options') return call({ action: 'options' });
    if (method === 'email_otp') {
      const pending = this.pendingDeletionChallenge;
      if (!pending || pending.userId !== session.userId) return null;
      result = await call({
        action: 'email',
        challengeToken: pending.challengeToken,
        emailOtpCode: code,
      });
    } else {
      const verifier = randomBytes(32).toString('base64url');
      const flowId = randomBytes(32).toString('base64url');
      const start = await call({
        action: 'start',
        provider: method,
        locale,
        flowId,
        codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      if (!active() || start?.kind !== 'start' || !protocol) return null;
      const destination = deletionAuthorizationUrl(method, start.authorizationUrl);
      const ticket = await new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => finish(null), 600000);
        const finish = (value: string | null) => {
          clearTimeout(timer);
          if (this.deletionCallback === receive) this.deletionCallback = null;
          resolve(value);
        };
        const receive = (raw: string | null) => {
          if (raw === null) {
            finish(null);
            return true;
          }
          const prefix = protocol + '://auth/browser#flow=' + flowId + '&';
          if (!raw.startsWith(prefix)) return false;
          finish(new URLSearchParams(raw.slice(prefix.length)).get('ticket'));
          return true;
        };
        this.deletionCallback = receive;
        void open(destination).catch(() => finish(null));
      });
      if (!ticket || !active()) return null;
      result = await call({ action: 'exchange', ticket, verifier });
    }
    if (!active()) return null;
    if (result?.kind === 'verified') {
      // The renderer receives an opaque local handle, never the server proof.
      const handle = randomBytes(32).toString('base64url');
      this.pendingDeletionChallenge = {
        userId: session.userId,
        challengeToken: result.proof,
        handle,
      };
      return { kind: 'verified', proof: handle };
    }
    return result;
  }
  async requestDeletionCode(
    locale: DisplayLocale,
  ): Promise<{ ok: true; resendAfterSeconds: number } | { ok: false; message: AlertMessage }> {
    const guard = ownerEpoch.guard();
    const session = await this.accessTokenSnapshot();
    const email = accountStore.user()?.email ?? null;
    if (!session || !guard.valid() || email === null)
      return { ok: false, message: { key: 'error.unauthorized' } };

    const result = await apiClient.requestEmailCode(email, locale, 'delete_account');
    if (!guard.valid()) return { ok: false, message: { key: 'error.otp_expired' } };
    if (!result.ok) {
      // The response code is a public interface, without Bearer credentials: its 401 (e.g., returned by the proxy) is unrelated to the current session.
      // Failure only occurs during the code generation step; sessions cannot be invalidated. If the protected DELETE /v1/me request returns a 401 error, it will still be treated as invalid.
      // The text does not say "Login is invalid": The session is still valid, the user only needs to resend the verification code.
      if (result.action === 'reauth') {
        logSessionFailure('auth.me.deletion_challenge.failed', result);
        return { ok: false, message: { key: 'error.email_undeliverable' } };
      }
      this.act('auth.me.deletion_challenge.failed', result, session.token);
      return { ok: false, message: { key: apiErrorMessageKey(result) } };
    }
    this.pendingDeletionChallenge = {
      userId: session.userId,
      challengeToken: result.data.challengeToken,
    };
    return { ok: true, resendAfterSeconds: result.data.resendAfterSeconds };
  }

  async deleteAccount(code: string): Promise<{ ok: true } | { ok: false; message: AlertMessage }> {
    const guard = ownerEpoch.guard();
    const session = await this.accessTokenSnapshot();
    if (!session) return { ok: false, message: { key: 'error.unauthorized' } };
    const pending = this.pendingDeletionChallenge;
    if (!guard.valid() || !pending || pending.userId !== session.userId) {
      return { ok: false, message: { key: 'error.otp_expired' } };
    }

    if (pending.handle !== undefined && pending.handle !== code)
      return { ok: false, message: { key: 'error.otp_expired' } };
    const result = await apiClient.deleteAccount(
      session.token,
      pending.challengeToken,
      pending.handle ? undefined : code,
    );
    if (!result.ok) {
      if (result.accountDeleted) return { ok: true };
      if (guard.valid()) {
        this.act('auth.me.delete.failed', result, session.token);
        if (result.action === 'restart_flow' && this.pendingDeletionChallenge === pending)
          this.pendingDeletionChallenge = null;
      }
      return { ok: false, message: { key: apiErrorMessageKey(result) } };
    }

    // Register the confirmed cancellation first. When the exit process is interrupted, initiate a process that can be resumed with a marker.
    this.confirmAccountDeletion(session.userId);
    return { ok: true };
  }

  private confirmAccountDeletion(userId: string): void {
    this.pendingLocalDeletions.add(userId);
    this.markLocalDeletion(userId);
    if (this.state?.userId === userId) this.signOutLocally('deleted');
    this.retryLocalCleanup();
  }

  get localCleanupStatus(): LocalCleanupStatus {
    return this.cleanupStatus;
  }

  private markLocalDeletion(ownerId: string): void {
    try {
      localData.markPendingDeletion(ownerId);
    } catch {
      logger.event('warn', { eventName: 'auth.local_data.mark_failed' });
    }
  }

  retryLocalCleanup(): LocalCleanupStatus {
    let listFailed = false;
    let journaled: string[] = [];
    try {
      journaled = localData.listPendingDeletions();
      for (const ownerId of journaled) {
        this.pendingLocalDeletions.add(ownerId);
      }
    } catch {
      listFailed = true;
      logger.event('warn', { eventName: 'auth.local_data.list_failed' });
    }
    for (const ownerId of this.pendingLocalDeletions) {
      if (!journaled.includes(ownerId)) this.markLocalDeletion(ownerId);
      // The token is created only after receiving confirmation from the server, and it can also recognize credentials remaining from the previous exit.
      if (this.state?.userId === ownerId) this.signOutLocally('deleted');
      try {
        this.clearDeletedSession(ownerId);
        localData.deleteOwner(ownerId);
        this.pendingLocalDeletions.delete(ownerId);
      } catch {
        logger.event('warn', { eventName: 'auth.local_data.delete_failed' });
      }
    }
    const status =
      this.pendingLocalDeletions.size > 0 ? 'pending' : listFailed ? 'unavailable' : 'clear';
    if (this.cleanupStatus !== status) {
      this.cleanupStatus = status;
      this.emit('local-cleanup-changed', status);
    }
    return status;
  }

  private clearDeletedSession(ownerId: string): void {
    let content: string;
    try {
      content = readFileSync(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const auth = AUTH_FILE_SCHEMA.parse(openAuthPayload(content));
    if (auth.userId === ownerId) this.clearPersisted();
  }

  /** Server-enabled directory; if the request fails, return null; set the interface to only retain Auto. */
  async speechProviders(): Promise<GetSpeechProvidersResponse | null> {
    // Same guard as syncUser: If the number is changed during the request or the same account is logged in again, the 401 response from the old request cannot be used to invalidate the new session.
    const guard = ownerEpoch.guard();
    const token = await this.accessToken();
    if (!token) return null;
    const result = await apiClient.speechProviders(token);
    if (!result.ok) {
      if (guard.valid()) this.act('speech.providers.fetch.failed', result, token);
      return null;
    }
    return result.data;
  }

  /**
   * When the server explicitly refuses a session, the server's status is the actual owner.
   *
   * Don't continue to trust the local expiresAt: Database recovery, account revocation, and other situations can cause the token to become invalid.
   * The client record has expired. Keeping it will only result in the same 401 being returned for every protected request.
   *
   * Invalid when passed as `token` only if it is still a current session credential: 401 applies only to the session that issued the request.
   */
  bindSessionRejection(token: string): ((deleted: boolean) => boolean) | undefined {
    if (this.state?.session.accessToken !== token) return;
    const guard = ownerEpoch.guard();
    return (deleted) => {
      if (!guard.valid() || this.state?.session.accessToken !== token) return false;
      if (deleted) this.confirmAccountDeletion(this.state.userId);
      else this.invalidateSession(token);
      return deleted;
    };
  }

  /** HTTP rejections identify their token. Voice callbacks without a token must present their captured owner. */
  invalidateSession(origin: string | OwnerGuard): void {
    if (!this.state) return;
    if (
      typeof origin === 'string'
        ? this.state.session.accessToken !== origin
        : !origin.valid() || this.state.userId !== origin.ownerId
    )
      return;
    this.signOutLocally('invalidated');
  }

  private signOutLocally(reason: SignOutReason): void {
    this.cancelLogin();
    this.discardPendingHandoff();
    this.state = null;
    this.avatar = null;
    this.lastSignOutReason = reason;
    this.quota = null;
    this.fileCapability = false;
    this.feedbackCapability = null;
    this.stats = null;
    this.entitlement = null;
    this.pendingDeletionChallenge = null;
    try {
      this.clearPersisted();
    } catch {
      logger.event('warn', { eventName: 'auth.persist.clear_failed' });
    }
    // Log out only unlinks the account directory, without deleting it: When logging in with the same account next time, the history and dictionary will still be there.
    localData.unbind();
    this.emit('changed', this.snapshot(), reason);
  }

  /** Written only for login, renewal, and logout purposes; not rewritten due to any changes in preferences. */
  private persist(next: PersistedAuth): boolean {
    if (this.state?.userId !== next.userId) {
      this.stats = null;
      this.quota = null;
      this.fileCapability = false;
      this.feedbackCapability = null;
    }
    this.state = next;
    this.lastSignOutReason = null;
    localData.bind(next.userId);
    try {
      const bytes = sealAuthPayload(JSON.stringify({ session: next.session, userId: next.userId }));
      // 0600 Takes effect from the first byte written: Writing the default permissions first and then using chmod will leave a legacy setting.
      // A short readable window, and this file contains session tokens. Windows has no permission bits, relying on a seal.
      if (bytes !== null) {
        writeBytesAtomic(this.filePath, bytes, 0o600);
        return true;
      }
      logger.event('warn', { eventName: 'auth.persist.seal_unavailable' });
    } catch {
      // Disk writing failure should not cause login failure: The state in memory is still valid.
      // The only cost is the need to log in again when starting next time.
      logger.event('warn', { eventName: 'auth.persist.write_failed' });
    }
    // Any branches that do not contain new content must delete the old files: There may still be seals from the previous account on the disk.
    // Keep it for the next startup, use the old userId to bind the local device back to the old account directory.
    try {
      this.clearPersisted();
    } catch {
      logger.event('warn', { eventName: 'auth.persist.clear_failed' });
    }
    return false;
  }

  private clearPersisted(): void {
    rmSync(this.filePath, { force: true });
  }
}

export const authStore = new AuthStore();
