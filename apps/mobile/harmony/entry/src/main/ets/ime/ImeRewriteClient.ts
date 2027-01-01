/**
 * Command mode writing request (Android `PressayRewriteClient`): the selection frozen when "Help me write" was
 * pressed (empty when none) + the spoken instruction → POST /api/v1/commands → the new text and its delivery
 * intent, in one round trip. Adjacent text is read-only.
 */
import hilog from '@ohos.hilog';
import http from '@ohos.net.http';
import util from '@ohos.util';
import { rcp } from '@kit.RemoteCommunicationKit';
import { HTTP_TIMEOUT_CODE } from './VoiceRunPolicy';
import { COMMAND_LIMITS } from '../generated/PressayRunPhase.generated';
import type { PressayStore } from '../pressay/PressayStore';
import {
  commandFailureReason,
  commandRejectionKey,
  commandTransportKey,
  instructionWithinLimit,
  parseCommandResult,
  selectionWithinLimit,
  type CommandFailureKey,
  type CommandResult,
} from './CommandPolicy';
import { API_BASE_URL } from './ImeVoiceSession';

export { canWriteBack, commandDelivery } from './CommandPolicy';
export type { CommandDelivery } from './CommandPolicy';

export type RewriteResult = CommandResult;

/** A failure the user can act on: `key` names the notice copy in the keyboard's TEXT table. */
export class RewriteError extends Error {
  readonly reason: ReturnType<typeof commandFailureReason>;
  constructor(
    readonly key: CommandFailureKey,
    timedOut = false,
  ) {
    super(key);
    this.reason = commandFailureReason(key, timedOut);
  }
}

/** One command request in flight: `cancel` aborts the HTTP request itself (Android `PendingRewrite.cancel`). */
export interface PendingRewrite {
  readonly result: Promise<RewriteResult>;
  cancel(): void;
}

export function rewriteSelection(
  store: PressayStore,
  clientHeader: string,
  expectedOwnerId: string | null,
  selection: string,
  instruction: string,
  displayLocale: string,
  context?: Record<string, string>,
): PendingRewrite {
  const request = http.createHttp();
  let cancelled = false;
  const result = (async (): Promise<RewriteResult> => {
    try {
      return await executeRewrite(
        request,
        store,
        clientHeader,
        expectedOwnerId,
        selection,
        instruction,
        displayLocale,
        context,
      );
    } finally {
      if (!cancelled) request.destroy();
    }
  })();
  return {
    result,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      // destroy() interrupts the request in flight, so the server sees the disconnect and stops the model call.
      request.destroy();
    },
  };
}

async function executeRewrite(
  request: http.HttpRequest,
  store: PressayStore,
  clientHeader: string,
  expectedOwnerId: string | null,
  selection: string,
  instruction: string,
  displayLocale: string,
  context?: Record<string, string>,
): Promise<RewriteResult> {
  // Owner gate and credentials from one auth snapshot, read just before going out.
  const auth = store.authSnapshot();
  if (!auth.accessToken || !auth.ownerId) throw new RewriteError('sessionExpired');
  if (auth.ownerId !== expectedOwnerId) throw new RewriteError('keptOriginal');
  if (!store.hasDataSendingConsent(auth.ownerId)) throw new RewriteError('consentRequired');
  // Limits are checked before going out: the material and the instruction are never sent or truncated.
  if (!instructionWithinLimit(instruction)) throw new RewriteError('commandFixInput');
  if (!selectionWithinLimit(selection)) throw new RewriteError('keptOriginal');
  const requestId = util.generateRandomUUID(false);
  const body = {
    requestId,
    semantics: 'writing',
    context,
    displayLocale,
    text: selection,
    instruction,
    vocabulary: store.vocabulary(auth.ownerId),
  };
  let response: http.HttpResponse;
  try {
    response = await request.request(`${API_BASE_URL}/api/v1/commands`, {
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
      // The shared client wait limit, above the server execution hard limit.
      readTimeout: COMMAND_LIMITS.requestTimeoutMs,
    });
  } catch (error) {
    throw new RewriteError(
      commandTransportKey(error),
      (error as { code?: number } | null)?.code === HTTP_TIMEOUT_CODE,
    );
  }
  if (response.responseCode === 401) {
    // Invalidate exactly the session this request used; a later sign-in or another account is untouched.
    store.invalidateSession(auth.accessToken, response.header);
    throw new RewriteError('sessionExpired');
  }
  if (response.responseCode < 200 || response.responseCode >= 300) {
    hilog.warn(
      0x5052,
      'PressayIme',
      'command rejected: %{public}d %{public}s',
      response.responseCode,
      errorCode(String(response.result)),
    );
    throw new RewriteError(
      commandRejectionKey(response.responseCode, String(response.result)),
      response.responseCode === 408 || response.responseCode === 504,
    );
  }
  const reply = parseCommandResult(String(response.result), requestId, selection);
  if (!reply) {
    hilog.warn(0x5052, 'PressayIme', 'command reply: malformed');
    throw new RewriteError('keptOriginal');
  }
  return reply;
}

export interface LearnedCandidate {
  word: string;
  heardAs: string;
}

/**
 * Dictionary learning judgment (Android `PressayLexemeClient`): POST /api/v1/dictionary/candidates with the
 * inserted text and the field before / after the user's edits. One attempt; any failure resolves to no
 * candidates. Owner and consent are checked against the same auth snapshot the token comes from.
 */
export async function judgeDictionaryCandidates(
  store: PressayStore,
  clientHeader: string,
  expectedOwnerId: string | null,
  insertedText: string,
  fullFieldBefore: string,
  fullFieldAfter: string,
  applicationIdentifier: string | null,
): Promise<LearnedCandidate[]> {
  const auth = store.authSnapshot();
  if (!auth.accessToken || !auth.ownerId || auth.ownerId !== expectedOwnerId) return [];
  if (!store.hasDataSendingConsent(auth.ownerId)) return [];
  const body: Record<string, unknown> = {
    requestId: util.generateRandomUUID(false),
    insertedText,
    before: { fullFieldContent: fullFieldBefore },
    after: { fullFieldContent: fullFieldAfter },
  };
  if (applicationIdentifier)
    body.application = { name: '', identifier: applicationIdentifier.slice(0, 200) };
  const request = http.createHttp();
  try {
    const response = await request.request(`${API_BASE_URL}/api/v1/dictionary/candidates`, {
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
      readTimeout: 30_000,
    });
    if (response.responseCode === 401) store.invalidateSession(auth.accessToken, response.header);
    if (response.responseCode < 200 || response.responseCode >= 300) return [];
    const payload = JSON.parse(String(response.result)) as { candidates?: unknown };
    if (!Array.isArray(payload.candidates)) return [];
    const result: LearnedCandidate[] = [];
    for (const item of payload.candidates as Record<string, unknown>[]) {
      const word = typeof item?.word === 'string' ? item.word.trim() : '';
      const heardAs = typeof item?.heardAs === 'string' ? item.heardAs.trim() : '';
      if (word && heardAs) result.push({ word, heardAs });
    }
    return result;
  } catch {
    return [];
  } finally {
    request.destroy();
  }
}

/**
 * The account remembers the translation language picked last (Android `PressayTranslationChoiceClient`):
 * PATCH /api/v1/me/preferences `{lastTranslationLanguage}`. One attempt, failures dropped silently; the main app
 * picks the value up on its next account pull. PATCH goes through Remote Communication Kit: @ohos.net.http has
 * no PATCH below API 26.
 */
export function rememberTranslationLanguage(
  store: PressayStore,
  clientHeader: string,
  expectedOwnerId: string | null,
  language: string,
): void {
  const auth = store.authSnapshot();
  if (!auth.accessToken || !auth.ownerId || auth.ownerId !== expectedOwnerId) return;
  if (!store.hasDataSendingConsent(auth.ownerId)) return;
  const accessToken = auth.accessToken;
  const session = rcp.createSession({
    requestConfiguration: { transfer: { timeout: { connectMs: 10_000, transferMs: 15_000 } } },
  });
  session
    .fetch(
      new rcp.Request(
        `${API_BASE_URL}/api/v1/me/preferences`,
        'PATCH',
        {
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
          Authorization: `Bearer ${auth.accessToken}`,
          'X-DF-Client': clientHeader,
        },
        JSON.stringify({ lastTranslationLanguage: language }),
      ),
    )
    .then(
      (response) => {
        session.close();
        if (response.statusCode === 401) store.invalidateSession(accessToken, response.headers);
      },
      () => session.close(),
    );
}

/** The error `code` of a rejected reply, for the log only (never the message: it may echo user text). */
function errorCode(body: string): string {
  try {
    const payload = JSON.parse(body) as { code?: unknown };
    return typeof payload.code === 'string' ? payload.code : 'no_code';
  } catch {
    return 'not_json';
  }
}
