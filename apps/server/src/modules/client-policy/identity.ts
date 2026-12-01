import {
  CLIENT_KIND_PLATFORM,
  DF_CLIENT_HEADER,
  DF_CLIENT_CAPABILITIES_HEADER,
  QUOTA_BACKUP_CAPABILITY,
  parseClientHeader,
  type ClientIdentity,
  type InstalledClientPlatform,
} from '@pressay/contracts';
import type { FastifyRequest } from 'fastify';

/** The header is an identity, not a credential; duplicate headers (arrays) are of invalid format, treated as unreported. */
export function clientIdentityOf(request: FastifyRequest): ClientIdentity | null {
  const value = request.headers[DF_CLIENT_HEADER];
  return parseClientHeader(typeof value === 'string' ? value : null);
}

/** Client platform requested to report itself; null when not reported or the shape is invalid. */
export function clientPlatformOf(request: FastifyRequest): InstalledClientPlatform | null {
  const identity = clientIdentityOf(request);
  return identity ? CLIENT_KIND_PLATFORM[identity.kind] : null;
}

/** Legacy versions can also upload historical recordings, but it must be explicitly stated that backup processing is supported after real-time token rejection. */
export function supportsQuotaBackup(request: FastifyRequest): boolean {
  const value = request.headers[DF_CLIENT_CAPABILITIES_HEADER];
  return (
    supportsSpeechFiles(request) && typeof value === 'string' && value === QUOTA_BACKUP_CAPABILITY
  );
}

/** File recovery and real-time ASR cover the same set of installed clients; unknown identities do not have the capability to retrieve files. */
export function supportsSpeechFiles(request: FastifyRequest): boolean {
  const platform = clientPlatformOf(request);
  return (
    platform === 'macos' || platform === 'windows' || platform === 'ios' || platform === 'android'
  );
}
