/**
 * Command mode writing request (Android `PressayRewriteClient`): the selection frozen when "Help me write" was
 * pressed (empty when none) + the spoken instruction → POST /api/v1/commands → the new text and its delivery
 * intent, in one round trip. The request carries no target-app context.
 */
import hilog from '@ohos.hilog';
import http from '@ohos.net.http';
import util from '@ohos.util';
import { rcp } from '@kit.RemoteCommunicationKit';
import { PressayStore } from '../pressay/PressayStore';
import { API_BASE_URL } from './ImeVoiceSession';

/** Contract `COMMAND_BODY.instruction` upper limit (Android `PressayCommandModePolicy.INSTRUCTION_MAX_CHARS`). */
export const INSTRUCTION_MAX_CHARS = 500;

export type CommandDelivery = 'replace' | 'insert';

export interface RewriteResult {
  text: string;
  delivery: CommandDelivery;
  /** From the reply; -1 when missing (then no history row is written, like Android). */
  wordCount: number;
}

/** A failure the user can act on: the message is already the copy to show. */
export class RewriteError extends Error {}

/**
 * Same decision as Android `PressayCommandModePolicy.delivery`: the reply must state its intent, and without a
 * frozen selection only insertion is possible.
 */
export function commandDelivery(wire: unknown, frozen: string): CommandDelivery | null {
  if (wire === 'replace') return frozen ? 'replace' : null;
  if (wire === 'insert') return 'insert';
  return null;
}

/**
 * Write-back gate (Android `PressayCommandModePolicy.canWriteBack`): replace only while the same selection is still
 * selected, insert only when nothing was selected at the press and nothing is selected now.
 */
export function canWriteBack(
  delivery: CommandDelivery,
  frozen: string,
  current: string | null,
): boolean {
  return delivery === 'replace' ? frozen.length > 0 && current === frozen : !frozen && !current;
}

export async function rewriteSelection(
  store: PressayStore,
  clientHeader: string,
  expectedOwnerId: string | null,
  selection: string,
  instruction: string,
): Promise<RewriteResult> {
  // Owner gate and credentials from one auth snapshot, read just before going out.
  const auth = store.authSnapshot();
  if (!auth.accessToken || !auth.ownerId)
    throw new RewriteError('登录已过期，请打开 Pressay 重新登录');
  if (auth.ownerId !== expectedOwnerId) throw new RewriteError('操作失败，已保留原文');
  if (!store.hasDataSendingConsent(auth.ownerId))
    throw new RewriteError('请先打开 Pressay 完成数据发送同意');
  const body = {
    requestId: util.generateRandomUUID(false),
    semantics: 'writing',
    text: selection,
    instruction: instruction.slice(0, INSTRUCTION_MAX_CHARS),
    vocabulary: store.vocabulary(auth.ownerId),
  };
  const request = http.createHttp();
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
      readTimeout: 45_000,
    });
  } catch (error) {
    hilog.warn(0x5052, 'PressayIme', 'command request failed: %{public}s', String(error));
    throw new RewriteError('操作失败，已保留原文');
  } finally {
    request.destroy();
  }
  if (response.responseCode === 401) throw new RewriteError('登录已过期，请打开 Pressay 重新登录');
  if (response.responseCode < 200 || response.responseCode >= 300) {
    hilog.warn(
      0x5052,
      'PressayIme',
      'command rejected: %{public}d %{public}s',
      response.responseCode,
      errorCode(String(response.result)),
    );
    throw new RewriteError(failureMessage(String(response.result)));
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(String(response.result)) as Record<string, unknown>;
  } catch {
    hilog.warn(0x5052, 'PressayIme', 'command reply: not JSON');
    throw new RewriteError('操作失败，已保留原文');
  }
  // A blank result never clears the selection or inserts nothing.
  const text = typeof payload.text === 'string' ? payload.text : '';
  if (!text.trim()) {
    hilog.warn(0x5052, 'PressayIme', 'command reply: blank text');
    throw new RewriteError('操作失败，已保留原文');
  }
  const delivery = commandDelivery(payload.delivery, selection);
  if (!delivery) {
    hilog.warn(
      0x5052,
      'PressayIme',
      'command reply: delivery %{public}s',
      String(payload.delivery),
    );
    throw new RewriteError('服务暂时不可用，请稍后重试');
  }
  const wordCount =
    typeof payload.wordCount === 'number' &&
    Number.isInteger(payload.wordCount) &&
    payload.wordCount >= 0
      ? payload.wordCount
      : -1;
  return { text, delivery, wordCount };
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
      () => session.close(),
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

function failureMessage(body: string): string {
  try {
    const payload = JSON.parse(body) as { code?: string };
    if (payload.code === 'quota_exhausted') return '本期额度已用完，请打开 Pressay 查看';
    if (payload.code === 'client_unsupported') return '当前版本已不受支持，请更新 Pressay';
    // Android `error_fix_input`: the model could not apply what was said; saying it differently can work.
    if (payload.code === 'command_instruction_unclear') return '这条指令没能执行，请换个说法';
  } catch {
    /* non-JSON response */
  }
  return '操作失败，已保留原文';
}
