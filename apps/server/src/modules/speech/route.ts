import { GET_SPEECH_PROVIDERS_ENDPOINT, type GetSpeechProvidersResponse } from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';

import { speechPolicyRepository } from '../../data-access/speech-policy.repository.js';
import { hasSpeechProviderCredential } from '../../integrations/asr/client-grant.js';
import { failure, sendServiceResult } from '../../platform/http/service-result.js';
import { logServerEvent } from '../../platform/logger.js';

import { findSupportedSpeechProvider, toDirectoryItem } from './provider-directory.js';
import { routeOptions } from '../../platform/http/http-semantics.js';

export function registerSpeechRoutes(app: FastifyInstance): void {
  app.get(
    GET_SPEECH_PROVIDERS_ENDPOINT.path,
    routeOptions(GET_SPEECH_PROVIDERS_ENDPOINT),
    async (_request, reply) => {
      try {
        const policy = await speechPolicyRepository.get();
        // Table only lists the providers who can truly sign in to grant at this moment: Members who lack credentials remain in the table.
        // Users can select a provider that is inevitably 503, and the failure occurs after pressing the voice shortcut key.
        // Use the same source for this check and candidate resolution (modules/speech/resolve.ts).
        const body: GetSpeechProvidersResponse = {
          revision: policy.revision,
          providers: policy.enabledProviderIds
            .map((id) => findSupportedSpeechProvider(id))
            .filter((provider) => provider !== null)
            .filter((provider) => hasSpeechProviderCredential(provider.id))
            .map((provider) => toDirectoryItem(provider)),
        };
        return sendServiceResult(reply, { ok: true, body });
      } catch (error) {
        // fail closed: Does not display any specific vendor when the strategy is unreadable. The client only retains Auto.
        logServerEvent('error', { eventName: 'speech.providers.policy_read_failed', error });
        return sendServiceResult(reply, failure('upstream_unavailable', '供应商目录暂时不可用'));
      }
    },
  );
}
