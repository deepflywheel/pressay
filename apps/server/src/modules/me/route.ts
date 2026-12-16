import {
  UPDATE_ADMIN_PREFERENCES_ENDPOINT,
  GET_ADMIN_ME_ENDPOINT,
  DELETE_ME_ENDPOINT,
  DELETE_ME_REQUEST_SCHEMA,
  GET_AVATAR_ENDPOINT,
  GET_WEBSITE_AVATAR_ENDPOINT,
  GET_ME_ENDPOINT,
  SPEECH_PROVIDER_AUTO,
  UPDATE_MY_PREFERENCES_ENDPOINT,
  UPDATE_MY_PREFERENCES_REQUEST_SCHEMA,
  type GetMeResponse,
  type UpdateMyPreferencesResponse,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';

import { createHash } from 'node:crypto';
import { loadAvatar, imageType } from '../../data-access/avatar.repository.js';
import { accountPublicKey } from '../../data-access/context-key.repository.js';
import { speechPolicyRepository } from '../../data-access/speech-policy.repository.js';
import { usageRecordRepository } from '../../data-access/usage-record.repository.js';
import {
  toAuthUser,
  toMyPreferences,
  userRepository,
  TranslationSelectionConflict,
} from '../../data-access/user.repository.js';
import {
  clientPlatformOf,
  supportsSpeechFiles,
  supportsQuotaBackup,
} from '../client-policy/identity.js';
import {
  failure,
  sendNoContentResult,
  sendServiceResult,
} from '../../platform/http/service-result.js';
import { parseBody } from '../../platform/http/validate.js';
import { consumeStripeHttpRequest } from '../billing/http-rate-limit.js';
import { authService } from '../auth/service.js';
import { findSupportedSpeechProvider } from '../speech/provider-directory.js';
import { invalidateSpeechRunTicketsForUser } from '../speech-runs/route.js';
import { speechFileService } from '../speech-files/service.js';
import { feedbackService } from '../feedback/service.js';
import { routeOptions } from '../../platform/http/http-semantics.js';

export function registerMeRoutes(app: FastifyInstance): void {
  for (const endpoint of [GET_AVATAR_ENDPOINT, GET_WEBSITE_AVATAR_ENDPOINT]) {
    app.get(endpoint.path, routeOptions(endpoint), async (request, reply) => {
      const { id, avatarVersion } = request.authUser!;
      reply
        .header('Cache-Control', 'private, no-cache')
        .header('Vary', 'Authorization, Cookie')
        .header('X-Content-Type-Options', 'nosniff');
      if (!avatarVersion) return sendServiceResult(reply, failure('not_found', 'No avatar'));
      const bytes = await loadAvatar(id, avatarVersion);
      const type = bytes && imageType(bytes);
      if (!bytes || !type)
        return sendServiceResult(reply, failure('upstream_unavailable', 'Avatar unavailable'));
      const tag = '"' + createHash('sha256').update(id).update(bytes).digest('hex') + '"';
      reply.header('ETag', tag);
      if (request.headers['if-none-match'] === tag) return reply.status(304).send();
      return sendServiceResult(reply.type(type), { ok: true, body: bytes });
    });
  }
  for (const endpoint of [GET_ME_ENDPOINT, GET_ADMIN_ME_ENDPOINT]) {
    app.get(endpoint.path, routeOptions(endpoint), async (request, reply) => {
      const account = request.authUser!;
      if (endpoint === GET_ME_ENDPOINT && account.avatarVersion)
        void loadAvatar(account.id, account.avatarVersion).catch(() => undefined);
      const speechFileCapabilities = speechFileService.capabilities();
      const policy = await usageRecordRepository.quotaPolicy(account.id, account.plan);
      const [quota, stats] = await Promise.all([
        speechFileCapabilities.enabled && supportsQuotaBackup(request)
          ? usageRecordRepository.quotaForVoice(account.id, policy.source)
          : usageRecordRepository.quota(account.id, account.plan),
        usageRecordRepository.stats(account.id),
      ]);
      const body: GetMeResponse = {
        user: toAuthUser(account),
        encryptionPublicKey: await accountPublicKey(account.id),
        preferences: toMyPreferences(account, clientPlatformOf(request)),
        quota,
        stats,
        speechFileCapabilities: {
          ...speechFileCapabilities,
          ...(!supportsSpeechFiles(request) ? { enabled: false, provider: null } : {}),
        },
        feedbackCapabilities: feedbackService.capabilities(),
        entitlement: {
          source: policy.source,
        },
      };
      return sendServiceResult(reply, { ok: true, body });
    });
  }

  for (const endpoint of [UPDATE_MY_PREFERENCES_ENDPOINT, UPDATE_ADMIN_PREFERENCES_ENDPOINT]) {
    app.patch(endpoint.path, routeOptions(endpoint), async (request, reply) => {
      const parsed = parseBody(UPDATE_MY_PREFERENCES_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);

      // Only provider IDs with "auto" or "Code Support ∩ Admin Enabled" can be set as account preferences.
      // Fail closed when the strategy is unreadable, refuse to write instead of allowing access.
      const requested = parsed.body.speechProvider;
      if (requested !== undefined && requested !== SPEECH_PROVIDER_AUTO) {
        if (!findSupportedSpeechProvider(requested)) {
          return sendServiceResult(
            reply,
            failure('conflict', '未知的语音供应商，请刷新供应商目录后重选'),
          );
        }
        try {
          const policy = await speechPolicyRepository.get();
          if (!policy.enabledProviderIds.includes(requested)) {
            return sendServiceResult(
              reply,
              failure('conflict', '该语音供应商当前未开放，请刷新供应商目录后重选'),
            );
          }
        } catch {
          return sendServiceResult(reply, failure('upstream_unavailable', '供应商目录暂时不可用'));
        }
      }

      // Whether the guidance is completed, categorized by requested platform (me [preferences.onboarding-per-platform]).
      const platform = clientPlatformOf(request);
      try {
        const updated = await userRepository.update(request.authUser!.id, parsed.body, platform);
        const body: UpdateMyPreferencesResponse = toMyPreferences(updated, platform);
        return sendServiceResult(reply, { ok: true, body });
      } catch (error) {
        if (error instanceof TranslationSelectionConflict)
          return sendServiceResult(reply, failure('conflict', error.message));
        throw error;
      }
    });
  }

  app.delete(DELETE_ME_ENDPOINT.path, routeOptions(DELETE_ME_ENDPOINT), async (request, reply) => {
    const denied = await consumeStripeHttpRequest(request.authUser!.id);
    if (denied) return sendNoContentResult(reply, denied);
    const parsed = parseBody(DELETE_ME_REQUEST_SCHEMA, request.body);
    if (!parsed.ok) return sendServiceResult(reply, parsed);
    const account = request.authUser!;
    const result = await authService.confirmAccountDeletion({
      account,
      ...('proof' in parsed.body
        ? { proof: parsed.body.proof, sessionToken: request.authToken! }
        : parsed.body),
    });
    if (!result.ok) return sendNoContentResult(reply, result);
    // The account deletion invalidates all unredeemed speech run tickets associated with this account. Conversation lines are deleted cascadally based on the foreign key, but there is an additional survival check on the redemption side to ensure integrity.
    invalidateSpeechRunTicketsForUser(account.id);
    return sendNoContentResult(reply, result);
  });
}
