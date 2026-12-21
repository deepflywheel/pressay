import { accountPrivateKey } from '../../data-access/context-key.repository.js';
import { openContext } from '../../platform/context-envelope.js';
import {
  FEEDBACK_AUDIO_CONTENT_TYPE,
  FEEDBACK_AUDIO_MAX_BYTES,
  type AdminFeedback,
  type AdminFeedbackAudioUrl,
  type AdminFeedbackQuery,
  type CreateFeedbackBody,
  type CreateFeedbackResponse,
  type FeedbackCapabilities,
  type FeedbackStatus,
  type ListAdminFeedbackResponse,
} from '@pressay/contracts';

import { runExclusiveMaintenance } from '../../platform/db/database.js';
import { getServerEnv } from '../../config/env.js';
import {
  FEEDBACK_DAILY_LIMIT,
  feedbackAudioKey,
  feedbackRepository,
  type FeedbackActor,
} from '../../data-access/feedback.repository.js';
import {
  failure,
  type NoContentServiceResult,
  type ServiceResult,
} from '../../platform/http/service-result.js';
import { createObjectStore, type ObjectStore } from '../../platform/object-store.js';

/** Validity period of the upload address. */
export const FEEDBACK_UPLOAD_TTL_SECONDS = 15 * 60;
/** Validity period of the Admin playback address. */
export const FEEDBACK_PLAYBACK_TTL_SECONDS = 5 * 60;

let storeOverride: ObjectStore | null | undefined;
let store: ObjectStore | null | undefined;

/** Return null when bucket is not configured: Feedback is still available, but recording is not supported. */
function audioStore(): ObjectStore | null {
  if (storeOverride !== undefined) return storeOverride;
  if (store !== undefined) return store;
  const env = getServerEnv();
  store = env.DF_FEEDBACK_AUDIO_BUCKET
    ? createObjectStore({
        bucket: env.DF_FEEDBACK_AUDIO_BUCKET,
        region: env.DF_FEEDBACK_AUDIO_REGION,
      })
    : null;
  return store;
}

/** For testing only: Replace the object storage; restore to environment parsing with undefined. */
export function __setFeedbackAudioStoreForTests(next: ObjectStore | null | undefined): void {
  storeOverride = next;
  store = undefined;
}

const expiresAt = (now: Date, seconds: number): string =>
  new Date(now.getTime() + seconds * 1_000).toISOString();

export const feedbackService = {
  capabilities(): FeedbackCapabilities {
    const enabled = getServerEnv().DF_FEEDBACK_ENABLED;
    return {
      enabled,
      audio: enabled && audioStore() !== null,
      maxAudioBytes: FEEDBACK_AUDIO_MAX_BYTES,
    };
  },

  async create(
    userId: string,
    body: CreateFeedbackBody,
    now: Date = new Date(),
  ): Promise<ServiceResult<CreateFeedbackResponse>> {
    if (!getServerEnv().DF_FEEDBACK_ENABLED) return failure('forbidden', '反馈尚未开放');
    const audio = audioStore();
    let row = await feedbackRepository.find(body.feedbackId);
    if (row && row.userId !== userId) return failure('conflict', '反馈标识已被占用');
    if (!row) {
      // The daily limit only restricts new submissions: Retries with the same feedbackId should not exceed the quota.
      if ((await feedbackRepository.countRecent(userId, now)) >= FEEDBACK_DAILY_LIMIT) {
        return failure('rate_limited', '今日反馈次数已达上限', { retryAfterSeconds: 60 * 60 });
      }
      const wire = body.entry.context;
      const privateKey =
        wire && '_encrypted' in wire ? await accountPrivateKey(userId).catch(() => null) : null;
      const entry = { ...body.entry, context: openContext(wire, privateKey) ?? null };
      row = await feedbackRepository.insert(
        userId,
        { ...body, entry },
        audio !== null && body.audioBytes !== null,
        now,
      );
      if (!row || row.userId !== userId) return failure('conflict', '反馈标识已被占用');
    }
    if (!audio || row.audioState !== 'pending' || row.audioBytes === null)
      return { ok: true, body: { audioUpload: null } };
    const url = await audio.presignPut(feedbackAudioKey(row.id), {
      contentType: FEEDBACK_AUDIO_CONTENT_TYPE,
      contentLength: row.audioBytes,
      expiresSeconds: FEEDBACK_UPLOAD_TTL_SECONDS,
    });
    if (!(await feedbackRepository.allowUpload(row.id, userId)))
      return failure('conflict', '反馈录音已失效');
    return {
      ok: true,
      body: {
        audioUpload: {
          url,
          contentType: FEEDBACK_AUDIO_CONTENT_TYPE,
          expiresAt: expiresAt(now, FEEDBACK_UPLOAD_TTL_SECONDS),
        },
      },
    };
  },

  async confirmAudio(userId: string, feedbackId: string): Promise<NoContentServiceResult> {
    const row = await feedbackRepository.find(feedbackId);
    if (!row || row.userId !== userId) return failure('not_found', '反馈不存在');
    if (row.audioState === 'attached') return { ok: true, body: null };
    const audio = audioStore();
    if (row.audioState !== 'pending' || !audio)
      return failure('conflict', '该反馈没有待确认的录音');
    const size = await audio.size(feedbackAudioKey(feedbackId));
    if (size === null || size !== row.audioBytes) return failure('conflict', '录音尚未上传完成');
    if (!(await feedbackRepository.markAudioAttached(feedbackId, userId, size))) {
      const current = await feedbackRepository.find(feedbackId);
      if (!current || current.userId !== userId) return failure('not_found', '反馈不存在');
      if (current.audioState !== 'attached') return failure('conflict', '该反馈没有待确认的录音');
    }
    return { ok: true, body: null };
  },

  async list(query: AdminFeedbackQuery): Promise<ListAdminFeedbackResponse> {
    return feedbackRepository.list(query);
  },

  async detail(feedbackId: string): Promise<ServiceResult<AdminFeedback>> {
    const feedback = await feedbackRepository.detail(feedbackId);
    return feedback ? { ok: true, body: feedback } : failure('not_found', '反馈不存在');
  },

  async setStatus(
    actor: FeedbackActor,
    feedbackId: string,
    status: FeedbackStatus,
    now: Date = new Date(),
  ): Promise<NoContentServiceResult> {
    return (await feedbackRepository.setStatus(feedbackId, status, actor, now))
      ? { ok: true, body: null }
      : failure('not_found', '反馈不存在');
  },

  async audioUrl(
    actor: FeedbackActor,
    feedbackId: string,
    now: Date = new Date(),
  ): Promise<ServiceResult<AdminFeedbackAudioUrl>> {
    const audio = audioStore();
    if (!audio) return failure('upstream_unavailable', '录音存储未配置');
    const access = await feedbackRepository.recordAudioAccess(feedbackId, actor, now);
    if (!access) return failure('not_found', '反馈不存在');
    if (!access.attached) return failure('conflict', '该反馈没有可播放的录音');
    return {
      ok: true,
      body: {
        url: await audio.presignGet(feedbackAudioKey(feedbackId), FEEDBACK_PLAYBACK_TTL_SECONDS),
        expiresAt: expiresAt(now, FEEDBACK_PLAYBACK_TTL_SECONDS),
      },
    };
  },

  async delete(
    actor: FeedbackActor,
    feedbackId: string,
    reason: string,
    now: Date = new Date(),
  ): Promise<NoContentServiceResult> {
    return (await feedbackRepository.deleteWithAudit(feedbackId, actor, reason, now))
      ? { ok: true, body: null }
      : failure('not_found', '反馈不存在');
  },

  /** Maintenance task round: Deleting expired items, recycling orphaned items, and clearing registered recording objects. */
  async sweep(now: Date = new Date()): Promise<void> {
    await feedbackRepository.expire(now);
    const audio = audioStore();
    if (!audio) return;
    // A second sweeper must not replay a stale list after the first one has
    // removed the purge registration and the key becomes available again.
    await runExclusiveMaintenance('feedback', async (client) => {
      for (const key of await feedbackRepository.pendingPurges(client, now)) {
        await audio.delete(key);
        await feedbackRepository.completePurge(client, key, now, FEEDBACK_UPLOAD_TTL_SECONDS);
      }
    });
  },
};
