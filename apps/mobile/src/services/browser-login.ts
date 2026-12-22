import {
  HANDOFF_TICKET_TTL_SECONDS,
  type CreateAuthSessionResponse,
  type DisplayLocale,
} from '@pressay/contracts';
import { AppState } from 'react-native';

import { mobileRuntime } from '../native/mobile-runtime';

import { deleteSession, exchangeHandoffTicket } from './api-client';
import { ApiError, NoResponseError } from './api-error';
import { devlog, type DevlogEntry } from './devlog';

/**
 * Host app browser login: Shared with desktop.
 *
 * After completing the Google or Apple authorization on the system authorization page, the website issues a one-time ticket for the binding challenge.
 * Return to the App via `<scheme>://auth/browser`, and then use this verifier for the exchange session. The native implementation only retrieves the PKCE secret and opens the authorization page.
 * The verifier is only valid within the closure of this call. It becomes invalid when the process restarts and does not resume the pending login process.
 */

/** Website selects protocol based on host: Development and build for pressay-dev, official build for pressay, paired with native scheme. */
export const APP_LOGIN_SCHEME = mobileRuntime.developmentBuild ? 'pressay-dev' : 'pressay';
const RETURN_URL = `${APP_LOGIN_SCHEME}://auth/browser`;
const SECRET = /^[A-Za-z0-9_-]{43}$/u;
/** Backoff mechanism for non-response transactions: Doubles the delay progressively, with a maximum delay of 8 seconds, and the total duration does not exceed the ticket's validity period. */
const EXCHANGE_RETRY_BASE_MS = 1_000;
const EXCHANGE_RETRY_CAP_MS = 8_000;
const WEB_PREFIX: Record<DisplayLocale, string> = {
  'en-US': 'en',
  'zh-CN': 'zh-hans',
  'zh-TW': 'zh-hant',
};

/** Handover method. email is the value still recognized for old-style login handover. */
export type LoginMethod = 'google' | 'apple' | 'email';

/** Failure outside of the authorization page: Invalid backtracking or invalid ticket. The message is only logged in the exception stack, with a unified prompt on the interface. */
export class BrowserLoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserLoginError';
  }
}

/**
 * The bounce format is complete, and the ticket is valid, but the flow does not match this process: a bounce due to late login from the previous round (or earlier).
 * It does not belong to this process. It does not redeem, does not interact with the verifier, and does not end this attempt.
 */
export class StaleLoginCallbackError extends BrowserLoginError {
  constructor() {
    super('stale login flow');
    this.name = 'StaleLoginCallbackError';
  }
}

export type BrowserLoginOutcome =
  | { kind: 'signed-in'; result: CreateAuthSessionResponse }
  /** The user closes the authorization page, or visits an official point without a ticket to "return to Pressay": silently returns to the initial screen. */
  | { kind: 'cancelled' }
  /** New process started or login page left: This result is invalid and cannot be recorded. */
  | { kind: 'superseded' };

let generation = 0;

/** Call when leaving the login page: the in-progress process is invalidated, and late sessions are revoked by the process itself. */
export function abandonBrowserLogin(): void {
  generation += 1;
}

export function websiteLoginUrl(
  locale: DisplayLocale,
  method: LoginMethod,
  flowId: string,
  challenge: string,
): string {
  // The Debug development station is located on the same development machine as the Metro; only email verification is available on the local network address.
  const origin = mobileRuntime.developmentBuild
    ? mobileRuntime.developmentWebsiteOrigin()
    : 'https://pressay.ai';
  return `${origin}/${WEB_PREFIX[locale]}/desktop-login/#flow=${flowId}&challenge=${challenge}&method=${method}`;
}

/** What stage of the process leads to failure: opening the authorization page, verification backtracking, redemption session. */
type LoginStage = 'browser' | 'callback' | 'exchange';

export async function signInWithWebsite(
  method: LoginMethod,
  locale: DisplayLocale,
): Promise<BrowserLoginOutcome> {
  const current = ++generation;
  let stage: LoginStage = 'browser';
  try {
    const secrets = await mobileRuntime.createOAuthSecrets();
    if (current !== generation) return { kind: 'superseded' };
    const loginUrl = websiteLoginUrl(locale, method, secrets.flowId, secrets.challenge);
    let ticket: string | null;
    for (;;) {
      stage = 'browser';
      const callback = await mobileRuntime.openBrowserSignIn(loginUrl, APP_LOGIN_SCHEME);
      if (current !== generation) return { kind: 'superseded' };
      // In native implementations, the user has closed the application is represented by nil/null. In the new architecture, nil may be equivalent to undefined, as both are synonymous.
      if (callback == null) return { kind: 'cancelled' };
      stage = 'callback';
      try {
        ticket = ticketFromCallback(callback, secrets.flowId);
        break;
      } catch (error) {
        if (!(error instanceof StaleLoginCallbackError)) throw error;
        // Return to the old process first: Do not redeem or consume this verifier. Reopen the authorization page of this process and continue waiting for the return.
        devlog('warn', 'auth.browser_login.stale_callback_ignored', { stage });
      }
    }
    if (ticket === null) return { kind: 'cancelled' };
    stage = 'exchange';
    const result = await exchangeUntilAnswered(ticket, secrets.verifier, current);
    if (result === null) return { kind: 'superseded' };
    if (current !== generation) {
      await deleteSession(result.session.accessToken).catch(() => undefined);
      return { kind: 'superseded' };
    }
    return { kind: 'signed-in', result };
  } catch (error) {
    devlog('warn', 'auth.browser_login.failed', failureDetails(stage, error));
    throw error;
  }
}

/**
 * The redemption is only retried when no server response is received, and only during the validity period of the ticket: On the Guohang iPhone, it is the first network request of the app.
 * The system will ask for confirmation via the internet. If the server fails to respond (including invalid tickets), it will be thrown as is; when the process is replaced, null will be returned.
 * If the request has already reached the server, replay will only result in an invalid ticket, and no second session will be signed out.
 */
async function exchangeUntilAnswered(
  ticket: string,
  verifier: string,
  current: number,
): Promise<CreateAuthSessionResponse | null> {
  const deadline = Date.now() + HANDOFF_TICKET_TTL_SECONDS * 1_000;
  for (let attempt = 1; ; attempt += 1) {
    const delay = Math.min(EXCHANGE_RETRY_BASE_MS * 2 ** (attempt - 1), EXCHANGE_RETRY_CAP_MS);
    try {
      return await exchangeHandoffTicket(ticket, verifier);
    } catch (error) {
      if (!(error instanceof NoResponseError) || Date.now() + delay >= deadline) throw error;
      devlog('warn', 'auth.browser_login.exchange_retry', { attempt });
      await backoffUntilActive(delay);
      if (current !== generation) return null;
      // A suspended app may resume long after the scheduled retry.
      if (Date.now() >= deadline) throw error;
    }
  }
}

/** Wait until the avoidance is completed; when the system pop-up (such as a network query) closes and the app returns to the foreground, it will end prematurely. */
function backoffUntilActive(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      subscription.remove();
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') finish();
    });
  });
}

/** Only record fixed categories and contract fields, do not record tickets, original text, or dynamic error messages. */
function failureDetails(stage: LoginStage, error: unknown): DevlogEntry['details'] {
  if (error instanceof BrowserLoginError) return { stage, reason: error.message };
  if (error instanceof NoResponseError) return { stage, reason: 'no_response' };
  if (error instanceof ApiError)
    return { stage, reason: 'rejected', status: error.status, action: error.action };
  return { stage, reason: 'unexpected' };
}

/**
 * The return jump must be `<scheme>://auth/browser#flow=…&ticket=…`: without a query, exactly two parameters, with flow being this process.
 * The same address without a fragment is the website "Return to Pressay" link, equivalent to closing (returning null).
 * Fragment manual parsing: URLs with RN 0.77 and URLSearchParams are largely unimplemented.
 */
export function ticketFromCallback(callback: string, flowId: string): string | null {
  if (callback === RETURN_URL) return null;
  const prefix = `${RETURN_URL}#`;
  if (!callback.startsWith(prefix)) throw new BrowserLoginError('unexpected return url');
  const params = new Map<string, string>();
  const pairs = callback.slice(prefix.length).split('&');
  for (const pair of pairs) {
    const separator = pair.indexOf('=');
    if (separator > 0)
      params.set(
        decodeURIComponent(pair.slice(0, separator)),
        decodeURIComponent(pair.slice(separator + 1)),
      );
  }
  if (pairs.length !== 2 || params.size !== 2 || !params.has('flow'))
    throw new BrowserLoginError('stale login flow');
  const ticket = params.get('ticket');
  if (!ticket || !SECRET.test(ticket)) throw new BrowserLoginError('invalid handoff ticket');
  // First, associate the bounce with the process: Bounces that are valid in shape but belong to another process are distinguished separately. The caller ignores them without ending the attempt.
  if (params.get('flow') !== flowId) throw new StaleLoginCallbackError();
  return ticket;
}
