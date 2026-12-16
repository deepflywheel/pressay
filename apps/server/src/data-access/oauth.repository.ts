import { randomUUID } from 'node:crypto';
import {
  googlePicture,
  pkceChallenge,
  secretHash,
  type OAuthFlow,
  type OAuthFlowStore,
} from '@deepflywheel/oauth';
import type { CreateAuthSessionResponse, LegalAcceptance } from '@pressay/contracts';
import type { PoolClient } from 'pg';
import { getServerEnv } from '../config/env.js';
import { getPool, withTransaction } from '../platform/db/database.js';
import { userRepository, toAuthUser } from './user.repository.js';
import { sessionRepository } from './session.repository.js';

import { loadAvatar } from './avatar.repository.js';
export class OAuthProofError extends Error {}

export async function saveLegalAcceptance(
  client: PoolClient,
  userId: string,
  legal: LegalAcceptance,
): Promise<void> {
  await client.query(
    `INSERT INTO legal_acceptances (id, user_id, terms_version, privacy_version, locale, accepted_at) VALUES ($1,$2,$3,$4,$5,$6)`,
    [randomUUID(), userId, legal.termsVersion, legal.privacyVersion, legal.locale, new Date()],
  );
}

type FlowMetadata =
  | LegalAcceptance
  | { deletionSession: string; locale: LegalAcceptance['locale'] };
export const oauthFlowStore: OAuthFlowStore<FlowMetadata> = {
  async create(flow) {
    await getPool().query('DELETE FROM oauth_flows WHERE expires_at <= $1', [new Date()]);
    await getPool().query(
      'INSERT INTO oauth_flows (state_hash, payload, expires_at) VALUES ($1,$2,$3)',
      [flow.stateHash, JSON.stringify(flow), flow.expiresAt],
    );
  },
  async takeState(hash, now, provider = 'google') {
    const result = await getPool().query<{ payload: OAuthFlow<FlowMetadata> }>(
      `UPDATE oauth_flows SET consumed_at = $2 WHERE state_hash = $1 AND consumed_at IS NULL AND expires_at > $2 AND COALESCE(payload->>'provider','google') = $3 RETURNING payload`,
      [hash, now, provider],
    );
    const flow = result.rows[0]?.payload;
    return flow ? { ...flow, expiresAt: new Date(flow.expiresAt) } : null;
  },
  async authorize(hash, input) {
    await getPool().query(
      `UPDATE oauth_flows SET ticket_hash=$2, subject=$3, email=$4, expires_at=$5,
 picture_url=CASE WHEN (payload->'metadata') ? 'deletionSession' THEN NULL ELSE $7 END
 WHERE state_hash=$1 AND expires_at > $6`,
      [
        hash,
        input.ticketHash,
        input.identity.subject,
        input.identity.email,
        input.expiresAt,
        new Date(),
        googlePicture(input.identity.picture),
      ],
    );
  },
};

export const oauthRepository = {
  async consumeDeletionTicket(
    client: PoolClient,
    ticket: string,
    verifier: string,
    session: string,
    userId: string,
  ): Promise<boolean | undefined> {
    const { rows } = await client.query<{ matches: boolean }>(
      `DELETE FROM oauth_flows f WHERE ticket_hash=$1 AND payload->'metadata'->>'deletionSession'=$2 AND payload->>'clientChallenge'=$3 AND expires_at>clock_timestamp()
RETURNING EXISTS(SELECT 1 FROM auth_identities i WHERE i.user_id=$4 AND i.provider=f.payload->>'provider' AND i.subject=f.subject) AS matches`,
      [secretHash(ticket), session, await pkceChallenge(verifier), userId],
    );
    return rows[0]?.matches;
  },
  async deleteExpired(): Promise<void> {
    await getPool().query('DELETE FROM oauth_flows WHERE expires_at <= $1', [new Date()]);
  },
  async complete(
    ticket: string,
    verifier: string,
    clientKind: 'web' | 'desktop',
    origin?: string,
    provider: 'google' | 'apple' = 'google',
  ): Promise<CreateAuthSessionResponse> {
    const challenge = await pkceChallenge(verifier);
    const response = await withTransaction(async (client) => {
      const result = await client.query<{
        payload: OAuthFlow<FlowMetadata>;
        subject: string;
        picture_url: string | null;
        email: string;
      }>(
        'SELECT payload, subject, email, picture_url FROM oauth_flows WHERE ticket_hash=$1 AND expires_at > $2 FOR UPDATE',
        [secretHash(ticket), new Date()],
      );
      const row = result.rows[0];
      if (
        !row ||
        'deletionSession' in row.payload.metadata ||
        (row.payload.provider ?? 'google') !== provider ||
        row.payload.client !== clientKind ||
        row.payload.clientChallenge !== challenge ||
        (clientKind === 'web' && new URL(row.payload.returnUrl).origin !== origin)
      )
        throw new OAuthProofError('Invalid OAuth proof');
      // Serialize by provider identity; unique user binding also rejects different subjects racing for one email.
      await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
        4173,
        parseInt(secretHash(`${provider}:${row.subject}`).slice(0, 7), 16),
      ]);
      const linked = await client.query<{ user_id: string }>(
        'SELECT user_id FROM auth_identities WHERE provider=$1 AND subject=$2',
        [provider, row.subject],
      );
      const user = linked.rows[0]
        ? await userRepository.findById(linked.rows[0].user_id, client)
        : await userRepository.findOrCreateByEmail(row.email, client);
      if (!user) throw new OAuthProofError('Deleted OAuth identity');
      if (!linked.rows[0])
        await client.query(
          'INSERT INTO auth_identities (provider, subject, user_id, created_at) VALUES ($1,$2,$3,$4)',
          [provider, row.subject, user.id, new Date()],
        );
      let avatarVersion = user.avatarVersion;
      if (provider === 'google') {
        const picture = row.picture_url;
        const updated = await client.query<{ avatar_version: string | null }>(
          `UPDATE users SET avatar_url=$2, avatar_checked_at=NULL,
          avatar_bytes=CASE WHEN avatar_url=$2 THEN avatar_bytes END,
          avatar_version=CASE WHEN avatar_url=$2 THEN avatar_version ELSE $3 END
          WHERE id=$1 RETURNING avatar_version`,
          [user.id, picture, picture ? randomUUID() : null],
        );
        avatarVersion = updated.rows[0]!.avatar_version;
      }
      await saveLegalAcceptance(client, user.id, row.payload.metadata);
      const session = await sessionRepository.create(
        user.id,
        getServerEnv().AUTH_SESSION_TTL_SECONDS,
        client,
        provider,
      );
      await client.query('DELETE FROM oauth_flows WHERE ticket_hash=$1', [secretHash(ticket)]);
      return {
        user: { ...toAuthUser(user), avatarVersion },
        session: { accessToken: session.token, expiresAt: session.expiresAt },
      };
    });
    if (provider === 'google' && response.user.avatarVersion)
      void loadAvatar(response.user.id, response.user.avatarVersion).catch(() => undefined);
    return response;
  },
};
