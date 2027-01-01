import {
  contractBillingTableNames,
  backfillBillingTransactionIds,
  expandBillingTransactionIds,
  expandBillingTransactions,
  indexBillingTransactionIds,
  validateBillingTransactionIds,
  validateBillingTransactions,
} from './billing-transaction-migrations.js';
import {
  contractBillingCommands,
  expandBillingAccountDeletion,
  validateBillingAccountDeletion,
} from './billing-account-deletion-migrations.js';
import { parseClientPolicyTable } from '../../config/client-policy-migration.js';
import { createHash } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { logServerEvent } from '../logger.js';

/**
 * PostgreSQL Migration Registry: Only additions, no modifications. Each entry has a unique ID and is recorded in schema_migrations.
 * The historical migration will cause the structure of the old and new libraries to diverge quietly; the factual source of the structural semantics is
 * contracts/entities/**。
 */
export interface Migration {
  readonly id: string;
  readonly statements: readonly string[];
  /**
   * Not executed item by item: Only used for `CREATE INDEX CONCURRENTLY` / `DROP INDEX CONCURRENTLY`
   * They cannot be executed within a transaction block.
   */
  readonly concurrent?: true;
  /** Contraction phase migration: Reference the registration key in contractions.ts, and delete or rename the old structure declared by that registration item. */
  readonly contract?: string;
}
export const POSTGRES_MIGRATIONS: readonly Migration[] = [
  {
    id: '0001_initial_schema',
    statements: [
      `CREATE TABLE users (
         id uuid PRIMARY KEY,
         email text NOT NULL UNIQUE,
         display_name text,
         plan text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro')),
         locale text NOT NULL DEFAULT 'zh-CN',
         created_at timestamptz NOT NULL,
         updated_at timestamptz NOT NULL
       )`,
      `CREATE TABLE sessions (
         id uuid PRIMARY KEY,
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         token_hash text NOT NULL UNIQUE,
         expires_at timestamptz NOT NULL,
         created_at timestamptz NOT NULL,
         last_seen_at timestamptz NOT NULL
       )`,
      `CREATE INDEX idx_sessions_user ON sessions(user_id)`,
      `CREATE TABLE email_otp_challenges (
         id uuid PRIMARY KEY,
         email text NOT NULL,
         code_hash text NOT NULL,
         attempts integer NOT NULL DEFAULT 0,
         expires_at timestamptz NOT NULL,
         consumed_at timestamptz,
         created_at timestamptz NOT NULL
       )`,
      `CREATE INDEX idx_email_otp_email ON email_otp_challenges(email, created_at)`,
      `CREATE TABLE voice_runs (
         id uuid PRIMARY KEY,
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         mode text NOT NULL,
         word_count integer NOT NULL DEFAULT 0,
         duration_ms integer NOT NULL DEFAULT 0,
         detected_language text,
         created_at timestamptz NOT NULL
       )`,
      `CREATE INDEX idx_voice_runs_user_created ON voice_runs(user_id, created_at)`,
      `CREATE TABLE quota_overrides (
         user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
         weekly_word_limit integer NOT NULL CHECK (weekly_word_limit > 0),
         expires_at timestamptz,
         reason text NOT NULL,
         created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
         created_at timestamptz NOT NULL,
         updated_at timestamptz NOT NULL
       )`,
      `CREATE INDEX idx_quota_overrides_expires ON quota_overrides(expires_at)`,
      `CREATE TABLE admin_audit_logs (
         id uuid PRIMARY KEY,
         actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
         actor_email text NOT NULL,
         target_user_id uuid NOT NULL,
         target_email text NOT NULL,
         action text NOT NULL,
         before_json jsonb,
         after_json jsonb,
         reason text NOT NULL,
         created_at timestamptz NOT NULL
       )`,
      `CREATE INDEX idx_admin_audit_created ON admin_audit_logs(created_at DESC)`,
      `CREATE INDEX idx_admin_audit_target ON admin_audit_logs(target_user_id, created_at DESC)`,
    ],
  },
  {
    id: '0002_product_events_and_pro_interest',
    statements: [
      `CREATE TABLE product_events (
         id uuid PRIMARY KEY,
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         name text NOT NULL,
         platform text NOT NULL,
         client_version text NOT NULL,
         destination text,
         outcome text,
         duration_ms integer,
         created_at timestamptz NOT NULL
       )`,
      `CREATE INDEX idx_product_events_name_created ON product_events(name, created_at DESC)`,
      `CREATE INDEX idx_product_events_user_created ON product_events(user_id, created_at DESC)`,
      `CREATE TABLE pro_interests (
         email text PRIMARY KEY,
         locale text NOT NULL,
         source text NOT NULL,
         created_at timestamptz NOT NULL,
         updated_at timestamptz NOT NULL
       )`,
      `CREATE INDEX idx_pro_interests_created ON pro_interests(created_at DESC)`,
    ],
  },
  {
    id: '0003_voice_recovery_idempotency',
    statements: [
      `ALTER TABLE voice_runs ADD COLUMN idempotency_key text`,
      `ALTER TABLE voice_runs ADD CONSTRAINT uq_voice_runs_user_idempotency UNIQUE (user_id, idempotency_key)`,
      `CREATE TABLE voice_recovery_requests (
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         run_id text NOT NULL,
         request_digest text NOT NULL,
         created_at timestamptz NOT NULL,
         completed_at timestamptz,
         PRIMARY KEY (user_id, run_id)
       )`,
      `CREATE INDEX idx_voice_recovery_created ON voice_recovery_requests(created_at)`,
    ],
  },
  {
    id: '0004_text_processing_idempotency',
    statements: [
      `CREATE TABLE text_processing_requests (
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         text_request_id text NOT NULL,
         request_digest text NOT NULL,
         created_at timestamptz NOT NULL,
         completed_at timestamptz,
         PRIMARY KEY (user_id, text_request_id)
       )`,
      `CREATE INDEX idx_text_processing_created ON text_processing_requests(created_at)`,
    ],
  },
  {
    id: '0005_usage_records_name',
    statements: [`ALTER TABLE voice_runs RENAME TO usage_records`],
  },
  {
    id: '0006_preferred_speech_provider',
    statements: [
      `ALTER TABLE users ADD COLUMN preferred_speech_provider text NOT NULL DEFAULT 'soniox'
      CONSTRAINT users_preferred_speech_provider_check
      CHECK (preferred_speech_provider IN ('soniox', 'assemblyai'))`,
    ],
  },
  {
    id: '0007_drop_voice_recovery_requests',
    statements: [`DROP TABLE voice_recovery_requests`],
  },
  {
    id: '0008_bailian_speech_provider',
    statements: [
      `ALTER TABLE users DROP CONSTRAINT users_preferred_speech_provider_check`,
      `ALTER TABLE users ADD CONSTRAINT users_preferred_speech_provider_check
      CHECK (preferred_speech_provider IN ('soniox', 'assemblyai', 'bailian'))`,
    ],
  },
  {
    id: '0009_speech_provider_policy',
    statements: [
      // Admin enable whitelist is a single routine per Realm+environment; provider id verification
      // Depends on server-side code support directory; cannot be locked by CHECK enumeration, otherwise adding an adapter would require modifying historical constraints.
      `CREATE TABLE speech_provider_policies (
         id text PRIMARY KEY CHECK (id = 'current'),
         enabled_provider_ids jsonb NOT NULL,
         revision integer NOT NULL CHECK (revision >= 0),
         updated_by uuid,
         updated_at timestamptz NOT NULL
       )`,
      // The first migration explicitly enabled the currently public three providers; thereafter, new adapters are defaulted to be disabled.
      `INSERT INTO speech_provider_policies (id, enabled_provider_ids, revision, updated_by, updated_at)
       VALUES ('current', '["soniox","assemblyai","bailian"]'::jsonb, 0, NULL, now())`,
      // Historically, Soniox was not a choice made by users. Existing accounts will be automatically migrated to this mode, and users can re-specify their preferences later.
      `ALTER TABLE users DROP CONSTRAINT users_preferred_speech_provider_check`,
      `UPDATE users SET preferred_speech_provider = 'auto'`,
      `ALTER TABLE users ALTER COLUMN preferred_speech_provider SET DEFAULT 'auto'`,
      // Provider-level Admin operations have no account targets: Remove NOT NULL from the audit target column.
      `ALTER TABLE admin_audit_logs ALTER COLUMN target_user_id DROP NOT NULL`,
      `ALTER TABLE admin_audit_logs ALTER COLUMN target_email DROP NOT NULL`,
    ],
  },
  {
    id: '0010_release_0_9',
    statements: [
      // 0.8 In production use; this migration is only an incremental evolution. All existing accounts, settlements, and request records will be retained as is.
      `ALTER TABLE users ALTER COLUMN locale DROP DEFAULT`,
      `ALTER TABLE users ALTER COLUMN locale DROP NOT NULL`,
      `ALTER TABLE users ADD COLUMN spoken_languages jsonb NOT NULL DEFAULT '[]'::jsonb`,
      `ALTER TABLE users ADD COLUMN output_language text NOT NULL DEFAULT 'auto'`,
      `ALTER TABLE users ADD COLUMN translate_targets jsonb NOT NULL DEFAULT '[]'::jsonb`,
      `ALTER TABLE users ADD COLUMN language_variants jsonb NOT NULL DEFAULT '[]'::jsonb`,
      `ALTER TABLE users ADD COLUMN history_retention text NOT NULL DEFAULT '30d'
         CHECK (history_retention IN ('none', '1d', '7d', '30d', 'forever'))`,
      `ALTER TABLE users ADD COLUMN onboarding_completed boolean NOT NULL DEFAULT false`,
      `ALTER TABLE users ADD COLUMN dictionary_revision bigint NOT NULL DEFAULT 0`,
      `ALTER TABLE users ADD COLUMN dictionary_pruned_revision bigint NOT NULL DEFAULT 0`,

      // All challenges in version 0.8 have been submitted; the new submission status will be populated from this fact, followed by stricter control over concurrency uniqueness.
      `ALTER TABLE email_otp_challenges ADD COLUMN delivery_state text`,
      `ALTER TABLE email_otp_challenges ADD COLUMN delivery_locale text`,
      `ALTER TABLE email_otp_challenges ADD COLUMN delivery_lease_expires_at timestamptz`,
      `UPDATE email_otp_challenges SET delivery_state = 'delivered', delivery_locale = 'zh-CN'`,
      `ALTER TABLE email_otp_challenges ALTER COLUMN delivery_state SET NOT NULL`,
      `ALTER TABLE email_otp_challenges ALTER COLUMN delivery_locale SET NOT NULL`,
      `ALTER TABLE email_otp_challenges ADD CONSTRAINT email_otp_challenges_delivery_state_check
         CHECK (delivery_state IN ('pending', 'delivered'))`,
      `ALTER TABLE email_otp_challenges ADD CONSTRAINT email_otp_challenges_delivery_locale_check
         CHECK (delivery_locale IN ('en-US', 'zh-CN', 'zh-TW'))`,
      `ALTER TABLE email_otp_challenges ADD CONSTRAINT email_otp_challenges_delivery_lease_check
         CHECK (
           (delivery_state = 'pending' AND delivery_lease_expires_at IS NOT NULL) OR
           (delivery_state = 'delivered' AND delivery_lease_expires_at IS NULL)
         )`,
      `CREATE UNIQUE INDEX email_otp_challenges_one_active_per_email_idx
         ON email_otp_challenges(email) WHERE consumed_at IS NULL`,

      // The old terms "compose" and "dictate" are now classified under the new term "dictate"; the deprecated term "ask" has been preserved for historical reasons. The term "edit" remains in use.
      // The empty idempotent key only existed in older versions of 0.8, and it generated legacy namespaces that never conflicted with new requests due to the primary key.
      `UPDATE usage_records
         SET idempotency_key = CASE
           WHEN idempotency_key IS NULL THEN 'legacy:' || id::text
           WHEN idempotency_key LIKE 'speech:%' OR idempotency_key LIKE 'writing:%'
             THEN idempotency_key
           WHEN mode IN ('dictate', 'compose') THEN 'speech:' || idempotency_key
           ELSE 'writing:' || idempotency_key
         END`,
      `UPDATE usage_records
         SET mode = CASE
           WHEN mode IN ('dictate', 'compose') THEN 'dictate'
           WHEN mode IN ('edit', 'ask') THEN 'edit'
           ELSE mode
         END`,
      `ALTER TABLE usage_records RENAME TO usage_settlements`,
      `ALTER TABLE usage_settlements RENAME COLUMN mode TO feature`,
      `ALTER TABLE usage_settlements RENAME COLUMN idempotency_key TO request_id`,
      `ALTER TABLE usage_settlements ALTER COLUMN request_id SET NOT NULL`,
      `ALTER TABLE usage_settlements ADD COLUMN funding text NOT NULL DEFAULT 'quota'
         CHECK (funding IN ('quota', 'credits'))`,
      `ALTER TABLE usage_settlements ALTER COLUMN funding DROP DEFAULT`,
      `ALTER TABLE usage_settlements ADD CONSTRAINT usage_settlements_feature_check
         CHECK (feature IN ('dictate', 'edit', 'translate', 'dictionary'))`,
      `CREATE UNIQUE INDEX usage_settlements_user_request_idx
         ON usage_settlements(user_id, request_id)`,

      `ALTER TABLE quota_overrides RENAME COLUMN weekly_word_limit TO words_limit_per_period`,
      `ALTER TABLE admin_audit_logs ADD CONSTRAINT admin_audit_logs_action_check
         CHECK (action IN ('quota_override_set', 'quota_override_revoked',
                           'speech_policy_updated', 'credit_granted'))`,

      `ALTER TABLE product_events ALTER COLUMN platform DROP NOT NULL`,
      `ALTER TABLE product_events ALTER COLUMN client_version DROP NOT NULL`,
      `ALTER TABLE pro_interests RENAME COLUMN source TO platform`,
      `ALTER TABLE text_processing_requests DROP CONSTRAINT text_processing_requests_pkey`,
      `ALTER TABLE text_processing_requests ADD COLUMN request_id text`,
      `UPDATE text_processing_requests SET request_id = text_request_id`,
      `ALTER TABLE text_processing_requests ALTER COLUMN request_id SET NOT NULL`,
      `ALTER TABLE text_processing_requests DROP COLUMN text_request_id`,
      `ALTER TABLE text_processing_requests RENAME TO rewrite_requests`,
      `ALTER TABLE rewrite_requests ADD PRIMARY KEY (user_id, request_id)`,

      `CREATE TABLE model_prices (
         id uuid PRIMARY KEY,
         capability text NOT NULL CHECK (capability IN ('llm', 'asr')),
         model text NOT NULL,
         unit text NOT NULL CHECK (unit IN ('token', 'audio_hour')),
         input_usd_micros_per_million bigint,
         cached_input_usd_micros_per_million bigint,
         output_usd_micros_per_million bigint,
         usd_micros_per_unit bigint,
         source_url text NOT NULL,
         effective_at timestamptz NOT NULL,
         created_at timestamptz NOT NULL,
         UNIQUE (capability, model, effective_at)
       )`,
      `INSERT INTO model_prices
         (id, capability, model, unit, input_usd_micros_per_million, cached_input_usd_micros_per_million,
          output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
       VALUES
         ('1d1c3c2a-0001-4a00-8000-000000000001', 'llm', 'qwen3.7-max', 'token', 2500000, 250000, 7500000, NULL,
          'https://www.alibabacloud.com/help/en/model-studio/model-pricing', '2026-07-15T00:00:00Z', now()),
         ('1d1c3c2a-0001-4a00-8000-000000000002', 'llm', 'qwen3.5-flash', 'token', 100000, 10000, 400000, NULL,
          'https://www.alibabacloud.com/help/en/model-studio/model-pricing', '2026-07-15T00:00:00Z', now()),
         ('1d1c3c2a-0001-4a00-8000-000000000003', 'asr', 'stt-rt-v5', 'audio_hour', NULL, NULL, NULL, 120000,
          'https://soniox.com/pricing', '2026-08-22T00:00:00Z', now()),
         ('1d1c3c2a-0001-4a00-8000-000000000004', 'asr', 'universal-3-5-pro', 'audio_hour', NULL, NULL, NULL, 450000,
          'https://www.assemblyai.com/pricing', '2026-08-22T00:00:00Z', now()),
         ('1d1c3c2a-0001-4a00-8000-000000000005', 'asr', 'qwen-audio-3.0-asr-flash-streaming', 'audio_hour',
          NULL, NULL, NULL, 324000,
          'https://www.alibabacloud.com/help/en/model-studio/model-pricing', '2026-08-22T00:00:00Z', now())`,
      `CREATE TABLE usage_events (
         id uuid PRIMARY KEY,
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         request_id text NOT NULL,
         feature text NOT NULL CHECK (feature IN ('dictate', 'edit', 'translate', 'dictionary')),
         capability text NOT NULL CHECK (capability IN ('llm', 'asr')),
         model text NOT NULL,
         input_tokens integer NOT NULL DEFAULT 0,
         cached_input_tokens integer NOT NULL DEFAULT 0,
         output_tokens integer NOT NULL DEFAULT 0,
         audio_ms integer NOT NULL DEFAULT 0,
         model_price_id uuid REFERENCES model_prices(id) ON DELETE SET NULL,
         usd_micros bigint NOT NULL DEFAULT 0,
         credits integer NOT NULL DEFAULT 0,
         occurred_at timestamptz NOT NULL,
         UNIQUE (user_id, request_id, capability, model)
       )`,
      `CREATE INDEX usage_events_user_occurred_idx ON usage_events (user_id, occurred_at)`,
      `CREATE TABLE credit_entries (
         id uuid PRIMARY KEY,
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         kind text NOT NULL CHECK (kind IN ('grant', 'consume')),
         amount integer NOT NULL,
         source text NOT NULL CHECK (source IN ('ops_grant', 'usage')),
         request_id text NOT NULL,
         reason text,
         created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
         created_at timestamptz NOT NULL,
         UNIQUE (user_id, request_id)
       )`,
      `CREATE TABLE dictionary_entries (
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         id text NOT NULL,
         word text NOT NULL,
         source text NOT NULL CHECK (source IN ('manual', 'composer_edit')),
         heard_as jsonb NOT NULL,
         frequency_used integer NOT NULL,
         last_used_at timestamptz,
         pinned boolean NOT NULL,
         created_at timestamptz NOT NULL,
         modified_at timestamptz NOT NULL,
         deleted_at timestamptz,
         revision bigint NOT NULL,
         PRIMARY KEY (user_id, id)
       )`,
      `CREATE INDEX dictionary_entries_user_revision_idx ON dictionary_entries (user_id, revision)`,

      // AssemblyAI has removed code support from version 0.9; strategies and account preferences have been rolled back, while historical rates are retained.
      `UPDATE speech_provider_policies
         SET enabled_provider_ids = enabled_provider_ids - 'assemblyai',
             revision = revision + 1,
             updated_at = now()
       WHERE id = 'current' AND enabled_provider_ids::text LIKE '%"assemblyai"%'`,
      `UPDATE users
         SET preferred_speech_provider = 'auto', updated_at = now()
       WHERE preferred_speech_provider = 'assemblyai'`,
    ],
  },
  {
    id: '0011_gpt_5_6',
    statements: [
      // Only the card prices for Bedrock GPT-5.6 at two levels were added.
      `INSERT INTO model_prices
         (id, capability, model, unit, input_usd_micros_per_million, cached_input_usd_micros_per_million,
          output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
       VALUES
         ('1d1c3c2a-0001-4a00-8000-000000000006', 'llm', 'us.openai.gpt-5.6-sol', 'token',
          4400000, 440000, 22000000, NULL,
          'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-56-sol.html',
          '2026-09-01T00:00:00Z', now()),
         ('1d1c3c2a-0001-4a00-8000-000000000007', 'llm', 'us.openai.gpt-5.6-luna', 'token',
          220000, 22000, 1320000, NULL,
          'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-56-luna.html',
          '2026-09-01T00:00:00Z', now())`,
    ],
  },
  {
    id: '0012_retire_composer',
    statements: [
      // Edit area deleted entirely: Only direct writing remains at the drop point, and server-side events no longer include destination;
      // The editing area events have been retired, and the historical lines have been cleared. The dictionary source has added "import"; the lines automatically learned from history are retained as they were in the composer_edit source.
      // It was not written in a specific direction, but it will still be useful when re-building the system in the future.
      `ALTER TABLE product_events DROP COLUMN destination`,
      `DELETE FROM product_events WHERE name IN ('composer_opened', 'composer_delivered_clean', 'composer_delivered_edited')`,
      // Inline CHECKs in PostgreSQL are named <table>_<column>_check; IF EXISTS prevents the name of the inline constraint from being registered.
      // The memory surrogate (pg-mem) can also complete the same migration chain.
      `ALTER TABLE dictionary_entries DROP CONSTRAINT IF EXISTS dictionary_entries_source_check`,
      `ALTER TABLE dictionary_entries ADD CONSTRAINT dictionary_entries_source_check CHECK (source IN ('manual', 'import', 'composer_edit'))`,
    ],
  },
  {
    id: '0013_observation_window',
    statements: [
      // Direct observation window restoration with automatic learning: The dictionary source has added the term "learned".
      `ALTER TABLE dictionary_entries DROP CONSTRAINT IF EXISTS dictionary_entries_source_check`,
      `ALTER TABLE dictionary_entries ADD CONSTRAINT dictionary_entries_source_check CHECK (source IN ('manual', 'import', 'learned', 'composer_edit'))`,
    ],
  },
  {
    id: '0014_command_usage',
    statements: [
      // /commands unified for editing and translation: historical features are now categorized under commands; idempotent keys and product events are treated as factual occurrences and remain unchanged.
      `ALTER TABLE usage_settlements DROP CONSTRAINT IF EXISTS usage_settlements_feature_check`,
      `ALTER TABLE usage_events DROP CONSTRAINT IF EXISTS usage_events_feature_check`,
      // pg-mem does not retain the inline constraint names of PostgreSQL; IF EXISTS allows the same migration chain to converge on a test substitute as well.
      `ALTER TABLE usage_events DROP CONSTRAINT IF EXISTS usage_events_constraint_1`,
      `UPDATE usage_settlements SET feature = 'command' WHERE feature IN ('edit', 'translate')`,
      `UPDATE usage_events SET feature = 'command' WHERE feature IN ('edit', 'translate')`,
      `ALTER TABLE usage_settlements ADD CONSTRAINT usage_settlements_feature_check
         CHECK (feature IN ('dictate', 'command', 'dictionary'))`,
      `ALTER TABLE usage_events ADD CONSTRAINT usage_events_feature_check
         CHECK (feature IN ('dictate', 'command', 'dictionary'))`,
    ],
  },
  {
    id: '0015_command_requests',
    statements: [`ALTER TABLE rewrite_requests RENAME TO command_requests`],
  },
  {
    id: '0016_google_oauth',
    statements: [
      `CREATE TABLE auth_identities (provider text NOT NULL, subject text NOT NULL, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at timestamptz NOT NULL, PRIMARY KEY (provider, subject), UNIQUE (provider, user_id))`,
      `CREATE TABLE oauth_flows (state_hash text PRIMARY KEY, payload jsonb NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz, ticket_hash text UNIQUE, subject text, email text)`,
      `CREATE INDEX idx_oauth_flows_expiry ON oauth_flows(expires_at)`,
      `CREATE TABLE legal_acceptances (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, terms_version text NOT NULL, privacy_version text NOT NULL, locale text NOT NULL, accepted_at timestamptz NOT NULL)`,
    ],
  },
  {
    id: '0017_remove_composer_edit_dictionary_source',
    statements: [
      // Edit area source exit dictionary contract; the old line no longer belongs to the current dictionary, directly cleared without retaining compatible branches.
      `DELETE FROM dictionary_entries WHERE source = 'composer_edit'`,
      `ALTER TABLE dictionary_entries DROP CONSTRAINT IF EXISTS dictionary_entries_source_check`,
      `ALTER TABLE dictionary_entries ADD CONSTRAINT dictionary_entries_source_check
         CHECK (source IN ('manual', 'import', 'learned'))`,
    ],
  },
  {
    id: '0018_remove_credits',
    statements: [
      `DROP TABLE credit_entries`,
      `ALTER TABLE usage_events DROP COLUMN credits`,
      `ALTER TABLE usage_settlements DROP COLUMN funding`,
      `DELETE FROM admin_audit_logs WHERE action = 'credit_granted'`,
      `ALTER TABLE admin_audit_logs DROP CONSTRAINT admin_audit_logs_action_check`,
      `ALTER TABLE admin_audit_logs ADD CONSTRAINT admin_audit_logs_action_check
         CHECK (action IN ('quota_override_set', 'quota_override_revoked', 'speech_policy_updated'))`,
    ],
  },
  {
    id: '0019_remove_quota_product_events',
    statements: [`DELETE FROM product_events WHERE name IN ('quota_warning', 'quota_exhausted')`],
  },
  {
    id: '0020_remove_server_product_events',
    statements: [
      `DELETE FROM product_events
         WHERE name IN ('dictation_started', 'dictation_completed', 'command_completed', 'rewrite_completed')`,
    ],
  },
  {
    id: '0021_asr_duration',
    statements: [
      `ALTER TABLE usage_settlements RENAME COLUMN duration_ms TO asr_duration_ms`,
      `ALTER TABLE usage_events RENAME COLUMN audio_ms TO asr_duration_ms`,
    ],
  },
  {
    id: '0022_raw_word_count',
    statements: [
      `ALTER TABLE usage_settlements ADD COLUMN raw_word_count integer NOT NULL DEFAULT 0`,
    ],
  },
  {
    id: '0023_user_email_lowercase',
    statements: [
      `ALTER TABLE users ADD CONSTRAINT users_email_lowercase_check
         CHECK (email = lower(email))`,
    ],
  },
  {
    id: '0024_dictionary_sync_state',
    statements: [
      // The dictionary sequence and the recycling line have their own domains and lock boundaries, so they no longer cause the User row lock to be occupied each time the dictionary is synchronized.
      // Only accounts with a specific state are transferred; both values are 0, and the absence of the state row is equivalent. The lazy creation will be done during the subsequent first synchronization.
      `CREATE TABLE dictionary_sync_states (
         user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
         revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
         pruned_revision bigint NOT NULL DEFAULT 0 CHECK (pruned_revision >= 0),
         CHECK (pruned_revision <= revision)
       )`,
      `INSERT INTO dictionary_sync_states (user_id, revision, pruned_revision)
         SELECT id, dictionary_revision, dictionary_pruned_revision
         FROM users
         WHERE dictionary_revision <> 0 OR dictionary_pruned_revision <> 0`,
      `ALTER TABLE users DROP COLUMN dictionary_revision`,
      `ALTER TABLE users DROP COLUMN dictionary_pruned_revision`,
    ],
  },
  {
    id: '0025_user_preferences',
    statements: [
      // Preferences have independent write-bounds and update times from account root facts; migrate all data first, then delete the old columns.
      `CREATE TABLE user_preferences (
         user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
         display_name text,
         locale text,
         preferred_speech_provider text NOT NULL DEFAULT 'auto',
         spoken_languages jsonb NOT NULL DEFAULT '[]'::jsonb,
         output_language text NOT NULL DEFAULT 'auto',
         translate_targets jsonb NOT NULL DEFAULT '[]'::jsonb,
         language_variants jsonb NOT NULL DEFAULT '[]'::jsonb,
         history_retention text NOT NULL DEFAULT '30d'
           CHECK (history_retention IN ('none', '1d', '7d', '30d', 'forever')),
         onboarding_completed boolean NOT NULL DEFAULT false,
         updated_at timestamptz NOT NULL
       )`,
      `INSERT INTO user_preferences
         (user_id, display_name, locale, preferred_speech_provider, spoken_languages,
          output_language, translate_targets, language_variants, history_retention,
          onboarding_completed, updated_at)
       SELECT id, display_name, locale, preferred_speech_provider, spoken_languages,
              output_language, translate_targets, language_variants, history_retention,
              onboarding_completed, updated_at
       FROM users`,
      // History updated_at is advanced by preference writing; the preference table inherits this moment, and the account root returns to the creation moment as an existing invariant.
      `UPDATE users SET updated_at = created_at`,
      `ALTER TABLE users DROP COLUMN display_name`,
      `ALTER TABLE users DROP COLUMN locale`,
      `ALTER TABLE users DROP COLUMN preferred_speech_provider`,
      `ALTER TABLE users DROP COLUMN spoken_languages`,
      `ALTER TABLE users DROP COLUMN output_language`,
      `ALTER TABLE users DROP COLUMN translate_targets`,
      `ALTER TABLE users DROP COLUMN language_variants`,
      // PostgreSQL uses column names for inline CHECKs, while pg-mem uses serial numbers; both explicitly remove the columns after deletion.
      `ALTER TABLE users DROP CONSTRAINT IF EXISTS users_history_retention_check`,
      `ALTER TABLE users DROP CONSTRAINT IF EXISTS users_constraint_2`,
      `ALTER TABLE users DROP COLUMN history_retention`,
      `ALTER TABLE users DROP COLUMN onboarding_completed`,
    ],
  },
  {
    id: '0026_usage_and_cost_records',
    statements: [
      // Both user-side usage and provider-side costs are persistent factual records, not financial settlements or telemetry events.
      `ALTER TABLE usage_settlements RENAME TO usage_records`,
      `ALTER TABLE usage_events RENAME TO cost_records`,
    ],
  },
  {
    id: '0027_usage_record_features',
    statements: [
      // Dictionary calls only incur vendor costs and do not belong to user quotas or statistical records; illegal stock directly causes migration failure.
      `ALTER TABLE usage_records DROP CONSTRAINT usage_settlements_feature_check`,
      `ALTER TABLE usage_records ADD CONSTRAINT usage_records_feature_check
         CHECK (feature IN ('dictate', 'command'))`,
    ],
  },
  {
    id: '0028_remove_user_updated_at',
    statements: [`ALTER TABLE users DROP COLUMN updated_at`],
  },
  {
    id: '0029_beta_pro_grants',
    statements: [
      // Beta Pro Claim Record: Unlimited availability, effectiveness depends on deployment configuration ruling.
      `CREATE TABLE beta_pro_grants (
         user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
         granted_at timestamptz NOT NULL
       )`,
    ],
  },
  {
    id: '0030_handoff_tickets',
    statements: [
      // One-time reminder receipt summary issued by the website for the desktop app: Can be exchanged or deleted upon expiration.
      `CREATE TABLE handoff_tickets (
         ticket_hash text PRIMARY KEY,
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         expires_at timestamptz NOT NULL,
         created_at timestamptz NOT NULL
       )`,
      `CREATE INDEX idx_handoff_tickets_expiry ON handoff_tickets(expires_at)`,
    ],
  },
  {
    id: '0031_remove_pro_interests',
    statements: [`DROP TABLE pro_interests`],
  },
  {
    id: '0032_onboarding_surveys',
    statements: [
      // Latest responses to the guide questionnaire: Written for each question, empty for unanswered questions; *_other is stored separately with other for self-filled instructions.
      `CREATE TABLE onboarding_surveys (
         user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
         source text,
         source_other text,
         role text,
         role_other text,
         industry text,
         industry_other text,
         platform text NOT NULL,
         locale text NOT NULL,
         updated_at timestamptz NOT NULL
       )`,
    ],
  },
  {
    // No language variant has a single end point for reading: Preference columns are removed along with contract fields.
    id: '0033_drop_language_variants',
    statements: [`ALTER TABLE user_preferences DROP COLUMN language_variants`],
  },
  {
    // No default translation targets set for the four ends: Preferential columns, contract fields, and default prompts for instructions are removed.
    id: '0034_drop_translate_targets',
    statements: [`ALTER TABLE user_preferences DROP COLUMN translate_targets`],
  },
  {
    id: '0035_run_terminal_product_events',
    statements: [
      `ALTER TABLE product_events ADD COLUMN mode text`,
      `ALTER TABLE product_events ADD CONSTRAINT product_events_mode_check
         CHECK (mode IS NULL OR mode IN ('dictation', 'command'))`,
      `UPDATE product_events SET name = CASE name
         WHEN 'direct_delivery_succeeded' THEN 'run_inserted'
         WHEN 'direct_delivery_recovered' THEN 'run_recovered'
         WHEN 'direct_delivery_failed' THEN 'run_delivery_failed'
         ELSE name END
       WHERE name IN ('direct_delivery_succeeded', 'direct_delivery_recovered', 'direct_delivery_failed')`,
    ],
  },
  {
    id: '0036_split_run_delivery_targets',
    statements: [
      `UPDATE product_events SET name = CASE name
         WHEN 'run_inserted' THEN 'run_editable_inserted'
         WHEN 'run_recovered' THEN CASE
           WHEN platform IN ('ios', 'android') THEN 'run_editable_history'
           ELSE 'run_editable_clipboard' END
         WHEN 'run_delivery_failed' THEN 'run_editable_failed'
         WHEN 'run_failed_preserved' THEN 'run_failed'
         ELSE name END
       WHERE name IN ('run_inserted', 'run_recovered', 'run_delivery_failed', 'run_failed_preserved')`,
    ],
  },
  {
    id: '0037_merge_cancelled_product_events',
    statements: [
      `UPDATE product_events SET name = 'run_cancelled'
       WHERE name = 'run_cancelled_preserved'`,
    ],
  },
  {
    id: '0038_remove_practice_product_events',
    statements: [`DELETE FROM product_events WHERE name = 'run_practice_completed'`],
  },
  {
    id: '0039_product_event_failure_reason',
    statements: [
      `ALTER TABLE product_events DROP COLUMN outcome`,
      `ALTER TABLE product_events ADD COLUMN reason text`,
    ],
  },
  {
    id: '0040_first_run_account_unique',
    statements: [
      `CREATE UNIQUE INDEX idx_product_events_first_run_user
       ON product_events(user_id, name) WHERE name = 'first_run'`,
    ],
  },
  {
    id: '0041_product_activity_analytics',
    statements: [
      `CREATE TABLE product_active_days (
         user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         active_day timestamptz NOT NULL,
         PRIMARY KEY (user_id, active_day)
       )`,
      `CREATE INDEX idx_product_active_days_day ON product_active_days(active_day)`,
      `CREATE TABLE product_active_months (
         month_start timestamptz PRIMARY KEY,
         active_users integer NOT NULL
       )`,
      `CREATE TABLE product_retention_weeks (
         week_start timestamptz PRIMARY KEY,
         registered_users integer NOT NULL,
         d1_users integer NOT NULL,
         d7_users integer NOT NULL,
         d30_users integer NOT NULL
       )`,
      `CREATE TABLE product_analytics_state (
         id integer PRIMARY KEY CHECK (id = 1),
         started_at timestamptz NOT NULL
       )`,
      `INSERT INTO product_analytics_state (id, started_at) VALUES (1, now())`,
    ],
  },
  {
    id: '0042_remove_product_event_duration',
    statements: [`ALTER TABLE product_events DROP COLUMN duration_ms`],
  },
  {
    id: '0043_handoff_pkce',
    statements: [`ALTER TABLE handoff_tickets ADD COLUMN code_challenge text`],
  },
  {
    id: '0044_gpt_6',
    statements: [
      // US Geo CRIS Standard Short Context Price for Dev Two-Level Model; additional version, no changes to historical prices.
      `INSERT INTO model_prices
         (id, capability, model, unit, input_usd_micros_per_million, cached_input_usd_micros_per_million,
          output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
       VALUES
         ('1d1c3c2a-0001-4a00-8000-000000000008', 'llm', 'us.openai.gpt-6-sol', 'token',
          2200000, 220000, 11000000, NULL,
          'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-sol.html',
          '2026-09-26T00:00:00Z', now()),
         ('1d1c3c2a-0001-4a00-8000-000000000009', 'llm', 'us.openai.gpt-6-luna', 'token',
          110000, 11000, 550000, NULL,
          'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-luna.html',
          '2026-09-26T00:00:00Z', now())`,
    ],
  },
  {
    id: '0045_client_events',
    statements: [
      `ALTER TABLE product_events RENAME TO client_events`,
      `ALTER TABLE client_events ADD COLUMN stop_key_to_delivery_ms integer
      CHECK (stop_key_to_delivery_ms >= 0)`,
      `ALTER TABLE client_events ADD COLUMN stop_sent_to_final_received_ms integer
      CHECK (stop_sent_to_final_received_ms >= 0)`,
      `ALTER TABLE client_events ADD COLUMN server_run_id uuid`,
    ],
  },
  {
    id: '0046_speech_run_timing',
    statements: [
      `CREATE TABLE speech_run_timings (
      run_id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mode text NOT NULL, stop_received_to_final_send_ms integer,
      tail_ms integer NOT NULL, settlement_ms integer NOT NULL,
      tail_full_input_chars integer CHECK (tail_full_input_chars >= 0),
      tail_full_output_chars integer CHECK (tail_full_output_chars >= 0),
      calls jsonb NOT NULL, created_at timestamptz NOT NULL
    )`,
      `CREATE INDEX idx_speech_run_timings_created ON speech_run_timings(created_at)`,
      `CREATE INDEX idx_speech_run_timings_user ON speech_run_timings(user_id)`,
    ],
  },

  {
    id: '0047_llm_token_categories',
    statements: [
      `ALTER TABLE model_prices RENAME COLUMN cached_input_usd_micros_per_million TO cache_read_input_usd_micros_per_million`,
      `ALTER TABLE model_prices ADD COLUMN cache_write_input_usd_micros_per_million bigint`,
      `ALTER TABLE cost_records RENAME COLUMN cached_input_tokens TO cache_read_input_tokens`,
      `ALTER TABLE cost_records ADD COLUMN cache_write_input_tokens integer`,
      // The history data preserved is the total input; Bedrock is already considered ordinary input. The missing write amount remains NULL, and the dollar snapshot remains unchanged.
      `UPDATE cost_records SET input_tokens = GREATEST(0, input_tokens - cache_read_input_tokens)
       WHERE capability = 'llm' AND model LIKE 'qwen%'`,
      // Append the current four item prices without modifying historical rows. Bailian still uses implicit caching, and the writes are merged into the regular input.
      `INSERT INTO model_prices
      (id, capability, model, unit, input_usd_micros_per_million, cache_read_input_usd_micros_per_million,
       cache_write_input_usd_micros_per_million, output_usd_micros_per_million, source_url, effective_at, created_at)
     VALUES
      ('1d1c3c2a-0001-4a00-8000-000000000010', 'llm', 'us.openai.gpt-6-sol', 'token',
       2200000, 220000, 2750000, 11000000,
       'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-sol.html', '2026-09-30T00:00:00Z', now()),
      ('1d1c3c2a-0001-4a00-8000-000000000011', 'llm', 'us.openai.gpt-6-luna', 'token',
       110000, 11000, 137500, 550000,
       'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-luna.html', '2026-09-30T00:00:00Z', now()),
      ('1d1c3c2a-0001-4a00-8000-000000000012', 'llm', 'us.openai.gpt-5.6-sol', 'token',
       4400000, 440000, 5500000, 22000000,
       'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-56-sol.html', '2026-09-30T00:00:00Z', now()),
      ('1d1c3c2a-0001-4a00-8000-000000000013', 'llm', 'us.openai.gpt-5.6-luna', 'token',
       220000, 22000, 275000, 1320000,
       'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-56-luna.html', '2026-09-30T00:00:00Z', now()),
      ('1d1c3c2a-0001-4a00-8000-000000000014', 'llm', 'qwen3.7-max', 'token',
       2500000, 500000, 0, 7500000,
       'https://help.aliyun.com/zh/model-studio/context-cache', '2026-09-30T00:00:00Z', now()),
      ('1d1c3c2a-0001-4a00-8000-000000000015', 'llm', 'qwen3.5-flash', 'token',
       100000, 20000, 0, 400000,
       'https://help.aliyun.com/zh/model-studio/context-cache', '2026-09-30T00:00:00Z', now())`,
    ],
  },

  {
    id: '0048_dictation_observation',
    statements: [
      `ALTER TABLE client_events ADD COLUMN dictation_observation text
      CHECK (dictation_observation IS NULL OR dictation_observation IN ('unmodified', 'modified'))`,
    ],
  },
  {
    id: '0049_onboarding_per_platform',
    statements: [
      `ALTER TABLE user_preferences
      ADD COLUMN onboarding_completed_macos boolean NOT NULL DEFAULT false,
      ADD COLUMN onboarding_completed_windows boolean NOT NULL DEFAULT false,
      ADD COLUMN onboarding_completed_ios boolean NOT NULL DEFAULT false,
      ADD COLUMN onboarding_completed_android boolean NOT NULL DEFAULT false`,
      // Previously only available as a desktop version: Completed accounts are only backed up for two desktop platforms, while mobile guidance is still available as usual.
      `UPDATE user_preferences
      SET onboarding_completed_macos = true, onboarding_completed_windows = true
      WHERE onboarding_completed`,
    ],
  },
  {
    id: '0050_race_usage_estimation',
    statements: [
      `ALTER TABLE cost_records ADD COLUMN estimated_call_count integer NOT NULL DEFAULT 0
      CHECK (estimated_call_count >= 0)`,
    ],
  },
  {
    id: '0051_client_delivery_timing',
    statements: [
      `ALTER TABLE client_events ADD COLUMN stop_key_to_stop_sent_ms integer
      CHECK (stop_key_to_stop_sent_ms >= 0)`,
      `ALTER TABLE client_events ADD COLUMN final_received_to_delivery_ms integer
      CHECK (final_received_to_delivery_ms >= 0)`,
    ],
  },
  {
    id: '0052_client_asr_timing',
    statements: [
      `ALTER TABLE client_events ADD COLUMN stop_key_to_asr_finished_ms integer
      CHECK (stop_key_to_asr_finished_ms >= 0)`,
      `ALTER TABLE client_events ADD COLUMN asr_finished_to_stop_sent_ms integer
      CHECK (asr_finished_to_stop_sent_ms >= 0)`,
    ],
  },
  {
    id: '0053_grok_4_7',
    statements: [
      // Grok 4.7 Standard US Geo CRIS; the model does not support cache write operations, and explicit registration with 0 is required.
      `INSERT INTO model_prices
       (id, capability, model, unit, input_usd_micros_per_million,
        cache_read_input_usd_micros_per_million, cache_write_input_usd_micros_per_million,
        output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
       ('37c51993-f712-4f2e-ac92-13e8234e1229', 'llm', 'us.xai.grok-4.7', 'token',
        2200000, 550000, 0, 6600000, NULL,
        'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-xai-grok-4-7.html',
        '2026-10-14T00:00:00Z', now())`,
    ],
  },
  {
    id: '0054_grok_cache_write_input_price',
    statements: [
      // Do not change the old price; cache write tokens in model-based racing estimations are charged at the standard input price of Grok.
      `INSERT INTO model_prices
       (id, capability, model, unit, input_usd_micros_per_million,
        cache_read_input_usd_micros_per_million, cache_write_input_usd_micros_per_million,
        output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
       ('10d63035-3a9f-4445-8b37-7cf25d7e7782', 'llm', 'us.xai.grok-4.7', 'token',
        2200000, 550000, 2200000, 6600000, NULL,
        'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-xai-grok-4-7.html',
        '2026-10-14T03:20:28Z', now())`,
    ],
  },
  {
    id: '0055_gpt_6_1_sol',
    statements: [
      // Standard US Geo CRIS Short Context; retains the immutable price of historical models.
      `INSERT INTO model_prices
       (id, capability, model, unit, input_usd_micros_per_million,
        cache_read_input_usd_micros_per_million, cache_write_input_usd_micros_per_million,
        output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
       ('10d63035-3a9f-4445-8b37-7cf25d7e7783', 'llm', 'us.openai.gpt-6.1-sol', 'token',
        2200000, 110000, 2750000, 11000000, NULL,
        'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-sol.html',
        '2026-10-14T00:00:00Z', now())`,
    ],
  },
  // New accounts are retained permanently by default; when creating an account, only user_id and updated_at fields are required.
  // The retention period takes the default value of the column. The values saved for existing accounts remain unchanged: it's not possible to distinguish which ones were selected by the user. The retention period is 30 days.
  {
    id: '0056_history_retention_forever',
    statements: [
      `ALTER TABLE user_preferences ALTER COLUMN history_retention SET DEFAULT 'forever'`,
    ],
  },
  {
    id: '0057_speech_run_started_at',
    statements: [`ALTER TABLE speech_run_timings ADD COLUMN started_at timestamptz`],
  },
  {
    id: '0058_speech_file_tasks',
    statements: [
      `CREATE TABLE speech_file_tasks (
      id uuid PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      request_id text NOT NULL, request_digest text NOT NULL, provider text NOT NULL, model text NOT NULL, mode text NOT NULL,
      byte_length integer NOT NULL, duration_ms integer NOT NULL, sha256 text NOT NULL,
      language_hints jsonb NOT NULL DEFAULT '[]', status text NOT NULL,
      upload_key text NOT NULL, sealed_key text NOT NULL, upload_expires_at timestamptz NOT NULL,
      expires_at timestamptz NOT NULL, provider_job_id text, submit_started_at timestamptz,
      next_poll_at timestamptz NOT NULL, lease_until timestamptz, lease_token uuid,
      reserved_seconds integer NOT NULL, actual_duration_ms integer,
      cost_recorded boolean NOT NULL DEFAULT false, cleanup_complete boolean NOT NULL DEFAULT false,
      error_code text, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
      UNIQUE(user_id,request_id)
    )`,
      `CREATE INDEX idx_speech_files_due ON speech_file_tasks(cleanup_complete,next_poll_at)`,
    ],
  },
  {
    id: '0059_client_start_key_pressed_at',
    statements: [
      `ALTER TABLE client_events ADD COLUMN start_key_pressed_at timestamptz`,
      `CREATE INDEX idx_client_events_start_key_pressed ON client_events(start_key_pressed_at) WHERE mode = 'dictation'`,
    ],
  },
  {
    id: '0060_client_file_asr_enabled',
    statements: [`ALTER TABLE client_events ADD COLUMN file_asr_enabled boolean`],
  },
  {
    id: '0061_aws_batch_asr_price',
    statements: [
      // us-west-2 Standard TranscribeAudio: $0.0001 per second, maintaining historical pricing.
      `INSERT INTO model_prices
      (id, capability, model, unit, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
      ('10d63035-3a9f-4445-8b37-7cf25d7e7784', 'asr', 'amazon-transcribe-batch', 'audio_hour', 360000,
       'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/transcribe/current/us-west-2/index.json',
       '2026-10-23T00:00:00Z', now())`,
    ],
  },
  {
    id: '0062_bailian_file_asr_price',
    statements: [
      // Bailian Beijing Document Model: Official USD price is 0.00003 USD per second, not converted from the RMB exchange rate.
      `INSERT INTO model_prices
      (id, capability, model, unit, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
      ('87fb32af-711e-47af-b3f1-d64ab69c30c8', 'asr', 'qwen-audio-3.0-asr-flash', 'audio_hour', 108000,
       'https://www.alibabacloud.com/help/en/model-studio/qwen-audio-3-0-asr-flash',
       '2026-10-23T00:00:00Z', now())`,
    ],
  },
  {
    id: '0063_file_direct_state',
    statements: [
      `ALTER TABLE speech_file_tasks ADD CONSTRAINT file_legacy_resources_settled CHECK (provider='bailian' OR cleanup_complete=true)`,
      `ALTER TABLE speech_file_tasks DROP CONSTRAINT file_legacy_resources_settled`,
      `ALTER TABLE speech_file_tasks RENAME COLUMN upload_expires_at TO deadline_at`,
      `ALTER TABLE speech_file_tasks RENAME COLUMN submit_started_at TO grant_started_at`,
      `ALTER TABLE speech_file_tasks RENAME COLUMN cleanup_complete TO settled`,
      `ALTER TABLE speech_file_tasks DROP COLUMN upload_key`,
      `ALTER TABLE speech_file_tasks DROP COLUMN sealed_key`,
      `ALTER TABLE speech_file_tasks DROP COLUMN provider_job_id`,
      `ALTER TABLE speech_file_tasks DROP COLUMN actual_duration_ms`,
      `UPDATE speech_file_tasks SET status='prepared' WHERE provider='bailian' AND status='uploading'`,
    ],
  },
  {
    id: '0064_elevenlabs_file_asr_price',
    statements: [
      // scribe_v2 Basic Rate: 0.22 USD/h; keyterms incurs an additional 20%, and a conservative upper estimate is uniformly applied.
      `INSERT INTO model_prices
      (id, capability, model, unit, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
      ('87fb32af-711e-47af-b3f1-d64ab69c30c9', 'asr', 'scribe_v2', 'audio_hour', 264000,
       'https://elevenlabs.io/pricing/api', '2026-10-23T00:00:00Z', now())`,
    ],
  },
  {
    id: '0065_speech_file_attempt_quota',
    statements: [
      // The product quota is calculated based on the number of new tasks; historical pricing, cost records, and task status are all retained.
      `ALTER TABLE speech_file_tasks DROP COLUMN reserved_seconds`,
      `CREATE INDEX idx_speech_files_user_created ON speech_file_tasks(user_id,created_at)`,
    ],
  },
  {
    id: '0066_speech_file_remove_byte_length',
    statements: [`ALTER TABLE speech_file_tasks DROP COLUMN byte_length`],
  },
  {
    id: '0067_speech_file_remove_audio_hash',
    statements: [`ALTER TABLE speech_file_tasks DROP COLUMN sha256`],
  },
  {
    id: '0068_speech_file_complete_metering',
    statements: [
      `ALTER TABLE speech_file_tasks DROP COLUMN request_digest`,
      `ALTER TABLE speech_file_tasks DROP COLUMN language_hints`,
      `ALTER TABLE speech_file_tasks ALTER COLUMN mode DROP NOT NULL`,
      `ALTER TABLE speech_file_tasks ALTER COLUMN duration_ms DROP NOT NULL`,
      `UPDATE speech_file_tasks SET mode=NULL,duration_ms=NULL WHERE status IN ('prepared','running','abandoned') AND cost_recorded=false`,
    ],
  },
  {
    id: '0069_client_event_audio_duration',
    statements: [
      `ALTER TABLE client_events ADD COLUMN audio_duration_ms integer CHECK (audio_duration_ms >= 0)`,
    ],
  },
  {
    id: '0070_gpt_6_1_terra',
    statements: [
      // Standard US Geo CRIS, short context; historical Sol and Grok price and cost snapshots, no changes made.
      `INSERT INTO model_prices
       (id, capability, model, unit, input_usd_micros_per_million,
        cache_read_input_usd_micros_per_million, cache_write_input_usd_micros_per_million,
        output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
       ('e45073bc-509e-472c-83db-779859769e1e', 'llm', 'us.openai.gpt-6.1-terra', 'token',
        1100000, 55000, 1375000, 5500000, NULL,
        'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-terra.html',
        '2026-10-26T00:00:00Z', now())`,
    ],
  },
  {
    id: '0071_claude_sonnet_5_5',
    statements: [
      // Standard US Geo CRIS; 5-minute cache write, no changes to historical models and cost snapshots.
      `INSERT INTO model_prices
       (id, capability, model, unit, input_usd_micros_per_million,
        cache_read_input_usd_micros_per_million, cache_write_input_usd_micros_per_million,
        output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
       ('cdd3a8e0-e1ab-4a14-a2e2-d4cb5f9c46f9', 'llm', 'us.anthropic.claude-sonnet-5-5', 'token',
        2200000, 110000, 2750000, 11000000, NULL,
        'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/us-west-2/index.json',
        '2026-10-30T00:00:00Z', now())`,
    ],
  },
  // Only new tables: Tickets from the old image are still in the process memory and will not be read after rollback; tickets issued by the new image are not recognized by the old image, and the loss of preheating is the same as each release.
  {
    id: '0072_speech_run_tickets',
    statements: [
      `CREATE TABLE speech_run_tickets (
      ticket_hash text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      credential_single_use boolean NOT NULL,
      expires_at timestamptz NOT NULL,
      redeemed_at timestamptz,
      created_at timestamptz NOT NULL
    )`,
      `CREATE INDEX idx_speech_run_tickets_user ON speech_run_tickets(user_id, expires_at)`,
      `CREATE INDEX idx_speech_run_tickets_expires ON speech_run_tickets(expires_at)`,
    ],
  },
  {
    id: '0073_translation_preferences',
    statements: [
      `ALTER TABLE user_preferences ADD COLUMN translation_languages jsonb NOT NULL DEFAULT '[]'::jsonb`,
    ],
  },
  {
    id: '0074_pressay_billing',
    statements: [
      // Financial facts are independent of logged-in users; create all tables first, then close the circular references of orders, subscriptions, and commands.
      `CREATE TABLE billing_accounts (
      id uuid NOT NULL,
      user_id uuid,
      realm text NOT NULL CHECK (realm = ANY (ARRAY['global'])),
      provider text NOT NULL CHECK (provider = ANY (ARRAY['stripe'])),
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      provider_account_id text NOT NULL,
      provider_customer_id text,
      monthly_pro_counted boolean NOT NULL DEFAULT false,
      yearly_pro_counted boolean NOT NULL DEFAULT false,
      deleting boolean NOT NULL DEFAULT false,
      retention_hold_reference text,
      retention_review_at timestamptz,
      detached_at timestamptz,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (user_id),
      UNIQUE (environment, provider_account_id, provider_customer_id),
      CHECK ((user_id IS NULL) = (detached_at IS NOT NULL))
    )`,
      `CREATE TABLE billing_adjustments (
      id uuid NOT NULL,
      grant_id uuid NOT NULL,
      refund_id uuid,
      dispute_id uuid,
      kind text NOT NULL CHECK (kind = ANY (ARRAY['retain', 'revoke', 'truncate', 'restore'])),
      effective_at timestamptz,
      reverses_id uuid,
      decision_reference text NOT NULL,
      source_key text NOT NULL,
      created_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (source_key),
      UNIQUE (reverses_id),
      CHECK ((refund_id IS NOT NULL)::int + (dispute_id IS NOT NULL)::int = 1)
    )`,
      `CREATE TABLE billing_checkout_attempts (
      id uuid NOT NULL,
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      provider_account_id text NOT NULL,
      order_id uuid NOT NULL,
      status text NOT NULL CHECK (status = ANY (ARRAY['preparing', 'open', 'completed', 'expired', 'failed'])),
      provider_customer_id text,
      provider_checkout_id text,
      checkout_url text,
      provider_idempotency_key text NOT NULL,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (provider_idempotency_key),
      UNIQUE (environment, provider_account_id, provider_checkout_id)
    )`,
      `CREATE TABLE billing_commands (
      id uuid NOT NULL,
      billing_account_id uuid NOT NULL,
      subscription_id uuid,
      request_id uuid NOT NULL,
      request_digest text NOT NULL,
      action text NOT NULL CHECK (action = ANY (ARRAY['switch_interval', 'clear_scheduled_change', 'cancel_at_period_end', 'resume', 'delete_account'])),
      expected_revision bigint,
      target_offer_id text,
      target_provider_price_id text,
      effective_at timestamptz,
      terms_version text,
      refund_policy_version text,
      acceptance_locale text CHECK (acceptance_locale = ANY (ARRAY['en-US', 'zh-CN', 'zh-TW'])),
      accepted_at timestamptz,
      verification_challenge_digest text,
      state text NOT NULL CHECK (state = ANY (ARRAY['processing', 'confirmed', 'failed'])),
      failure_code text CHECK (failure_code = ANY (ARRAY['conflict', 'upstream_unavailable'])),
      provider_idempotency_key text NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (billing_account_id, request_id),
      UNIQUE (provider_idempotency_key),
      CHECK ((action = 'delete_account' AND accepted_at IS NOT NULL AND verification_challenge_digest IS NOT NULL)
        OR (action <> 'delete_account' AND verification_challenge_digest IS NULL))
    )`,
      `CREATE TABLE billing_disputes (
      id uuid NOT NULL,
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      provider_account_id text NOT NULL,
      revision bigint NOT NULL DEFAULT 0,
      payment_id uuid NOT NULL,
      provider_dispute_id text NOT NULL,
      amount_minor bigint NOT NULL,
      status text NOT NULL CHECK (status = ANY (ARRAY['open', 'won', 'lost'])),
      observation_key text NOT NULL,
      observed_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (environment, provider_account_id, provider_dispute_id),
      CHECK (amount_minor > 0)
    )`,
      `CREATE TABLE billing_events (
      id uuid NOT NULL,
      provider text NOT NULL CHECK (provider = ANY (ARRAY['stripe'])),
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      provider_account_id text NOT NULL,
      provider_event_id text NOT NULL,
      payload_digest text NOT NULL,
      event_type text NOT NULL,
      object_type text NOT NULL CHECK (object_type = ANY (ARRAY['checkout', 'invoice', 'subscription', 'schedule', 'refund', 'dispute', 'unknown'])),
      object_id text,
      provider_created_at timestamptz NOT NULL,
      status text NOT NULL CHECK (status = ANY (ARRAY['accepted', 'processed', 'ignored'])),
      received_at timestamptz NOT NULL,
      processed_at timestamptz,
      PRIMARY KEY (id),
      UNIQUE (environment, provider_account_id, provider_event_id)
    )`,
      `CREATE TABLE billing_grants (
      id uuid NOT NULL,
      billing_account_id uuid NOT NULL,
      order_id uuid NOT NULL,
      payment_id uuid NOT NULL,
      provider text NOT NULL CHECK (provider = ANY (ARRAY['stripe'])),
      seller_entity text NOT NULL CHECK (seller_entity = ANY (ARRAY['deepflywheel_hk'])),
      buyer_country text,
      buyer_subdivision text,
      plan text NOT NULL CHECK (plan = ANY (ARRAY['pro'])),
      starts_at timestamptz NOT NULL,
      ends_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (payment_id),
      UNIQUE (order_id),
      CHECK (ends_at > starts_at)
    )`,
      `CREATE TABLE billing_metrics (
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      monthly_pro_users_total bigint NOT NULL DEFAULT 0,
      yearly_pro_users_total bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (environment),
      CHECK (monthly_pro_users_total >= 0),
      CHECK (yearly_pro_users_total >= 0)
    )`,
      `CREATE TABLE billing_orders (
      id uuid NOT NULL,
      billing_account_id uuid NOT NULL,
      provider text NOT NULL CHECK (provider = ANY (ARRAY['stripe'])),
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      provider_account_id text NOT NULL,
      request_id uuid,
      request_digest text,
      kind text NOT NULL CHECK (kind = ANY (ARRAY['initial', 'renewal'])),
      subscription_id uuid,
      provider_invoice_id text,
      product_id text NOT NULL CHECK (product_id = ANY (ARRAY['pressay_pro'])),
      offer_id text NOT NULL,
      plan text NOT NULL CHECK (plan = ANY (ARRAY['pro'])),
      interval text NOT NULL CHECK (interval = ANY (ARRAY['month', 'year'])),
      interval_count int NOT NULL DEFAULT 1,
      amount_minor bigint NOT NULL,
      currency text NOT NULL CHECK (currency = ANY (ARRAY['USD'])),
      purchase_mode text NOT NULL CHECK (purchase_mode = ANY (ARRAY['subscription'])),
      provider_product_id text NOT NULL,
      provider_price_id text NOT NULL,
      seller_entity text NOT NULL CHECK (seller_entity = ANY (ARRAY['deepflywheel_hk'])),
      buyer_country text,
      buyer_subdivision text,
      tax_category text NOT NULL CHECK (tax_category = ANY (ARRAY['ai_service_with_downloadable_component'])),
      provider_tax_code text,
      tax_registration text NOT NULL CHECK (tax_registration = ANY (ARRAY['registered', 'unregistered', 'unknown'])),
      tax_source_version text,
      tax_collected_minor bigint,
      tax_due_minor bigint,
      terms_version text NOT NULL,
      refund_policy_version text NOT NULL,
      acceptance_locale text NOT NULL CHECK (acceptance_locale = ANY (ARRAY['en-US', 'zh-CN', 'zh-TW'])),
      accepted_at timestamptz NOT NULL,
      status text NOT NULL CHECK (status = ANY (ARRAY['pending', 'paid', 'expired', 'partially_refunded', 'refunded', 'reversed'])),
      expires_at timestamptz,
      paid_at timestamptz,
      service_starts_at timestamptz,
      service_ends_at timestamptz,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (billing_account_id, request_id),
      UNIQUE (environment, provider_account_id, provider_invoice_id),
      CHECK (amount_minor > 0),
      CHECK (interval_count = 1),
      CHECK (service_ends_at IS NULL OR service_ends_at > service_starts_at)
    )`,
      `CREATE TABLE billing_payments (
      id uuid NOT NULL,
      billing_account_id uuid NOT NULL,
      provider text NOT NULL CHECK (provider = ANY (ARRAY['stripe'])),
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      provider_account_id text NOT NULL,
      order_id uuid NOT NULL,
      provider_invoice_id text NOT NULL,
      provider_payment_intent_id text NOT NULL,
      provider_charge_id text NOT NULL,
      provider_balance_transaction_id text,
      method text NOT NULL CHECK (method = ANY (ARRAY['card', 'alipay'])),
      amount_minor bigint NOT NULL,
      currency text NOT NULL CHECK (currency = ANY (ARRAY['USD'])),
      refunded_amount_minor bigint NOT NULL DEFAULT 0,
      reversed_amount_minor bigint NOT NULL DEFAULT 0,
      settlement_currency text,
      settlement_gross_minor bigint,
      settlement_fee_minor bigint,
      settlement_net_minor bigint,
      paid_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (order_id),
      UNIQUE (environment, provider_account_id, provider_invoice_id),
      UNIQUE (environment, provider_account_id, provider_payment_intent_id),
      UNIQUE (environment, provider_account_id, provider_charge_id),
      CHECK (amount_minor > 0),
      CHECK (refunded_amount_minor >= 0 AND refunded_amount_minor <= amount_minor)
    )`,
      `CREATE TABLE billing_refunds (
      id uuid NOT NULL,
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      provider_account_id text NOT NULL,
      revision bigint NOT NULL DEFAULT 0,
      payment_id uuid NOT NULL,
      provider_refund_id text NOT NULL,
      amount_minor bigint NOT NULL,
      status text NOT NULL CHECK (status = ANY (ARRAY['pending', 'succeeded', 'failed', 'cancelled'])),
      reason text NOT NULL CHECK (reason = ANY (ARRAY['legal', 'service_discontinued', 'unclassified'])),
      entitlement_action text CHECK (entitlement_action = ANY (ARRAY['retain', 'revoke', 'truncate'])),
      effective_at timestamptz,
      decision_reference text,
      cancel_subscription boolean,
      observation_key text NOT NULL,
      provider_created_at timestamptz NOT NULL,
      observed_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (environment, provider_account_id, provider_refund_id),
      CHECK (amount_minor > 0)
    )`,
      `CREATE TABLE billing_subscriptions (
      id uuid NOT NULL,
      billing_account_id uuid NOT NULL,
      provider text NOT NULL CHECK (provider = ANY (ARRAY['stripe'])),
      environment text NOT NULL CHECK (environment = ANY (ARRAY['sandbox', 'live'])),
      provider_account_id text NOT NULL,
      initial_order_id uuid NOT NULL,
      provider_subscription_id text NOT NULL,
      provider_item_id text NOT NULL,
      provider_schedule_id text,
      offer_id text NOT NULL,
      provider_price_id text NOT NULL,
      status text NOT NULL CHECK (status = ANY (ARRAY['incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused', 'incomplete_expired', 'cancelled'])),
      period_starts_at timestamptz,
      period_ends_at timestamptz,
      cancel_at_period_end boolean NOT NULL DEFAULT false,
      scheduled_command_id uuid,
      processing_command_id uuid,
      revision bigint NOT NULL DEFAULT 0,
      observed_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (initial_order_id),
      UNIQUE (environment, provider_account_id, provider_subscription_id),
      CHECK (revision >= 0)
    )`,
      `CREATE TABLE billing_tasks (
      id uuid NOT NULL,
      kind text NOT NULL CHECK (kind = ANY (ARRAY['order', 'subscription', 'command', 'refund', 'dispute', 'event', 'daily_reconciliation'])),
      target_id uuid,
      business_key text NOT NULL,
      state text NOT NULL CHECK (state = ANY (ARRAY['pending', 'running', 'complete', 'attention'])),
      attempts int NOT NULL DEFAULT 0,
      next_attempt_at timestamptz NOT NULL,
      lease_token uuid,
      lease_expires_at timestamptz,
      last_error text CHECK (last_error = ANY (ARRAY['provider_unavailable', 'reference_mismatch', 'catalog_drift', 'tax_unknown', 'refund_decision_required', 'lease_lost'])),
      scan_cursor text,
      scan_started_at timestamptz,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (business_key),
      CHECK (attempts >= 0)
    )`,
      `CREATE TABLE billing_tax_entries (
      id uuid NOT NULL,
      order_id uuid NOT NULL,
      payment_id uuid NOT NULL,
      refund_id uuid,
      dispute_id uuid,
      kind text NOT NULL CHECK (kind = ANY (ARRAY['sale', 'refund', 'reversal', 'correction'])),
      reverses_id uuid,
      source_key text NOT NULL,
      currency text NOT NULL CHECK (currency = ANY (ARRAY['USD'])),
      gross_minor bigint NOT NULL,
      collected_minor bigint,
      due_minor bigint,
      tax_source_version text,
      buyer_country text,
      buyer_subdivision text,
      seller_entity text NOT NULL CHECK (seller_entity = ANY (ARRAY['deepflywheel_hk'])),
      tax_registration text NOT NULL CHECK (tax_registration = ANY (ARRAY['registered', 'unregistered', 'unknown'])),
      occurred_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL,
      PRIMARY KEY (id),
      UNIQUE (source_key),
      UNIQUE (reverses_id)
    )`,
      `ALTER TABLE billing_accounts ADD CONSTRAINT billing_accounts_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL NOT VALID`,
      `ALTER TABLE billing_accounts VALIDATE CONSTRAINT billing_accounts_user_id_fkey`,
      `ALTER TABLE billing_adjustments ADD CONSTRAINT billing_adjustments_grant_id_fkey
      FOREIGN KEY (grant_id) REFERENCES billing_grants (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_adjustments VALIDATE CONSTRAINT billing_adjustments_grant_id_fkey`,
      `ALTER TABLE billing_adjustments ADD CONSTRAINT billing_adjustments_refund_id_fkey
      FOREIGN KEY (refund_id) REFERENCES billing_refunds (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_adjustments VALIDATE CONSTRAINT billing_adjustments_refund_id_fkey`,
      `ALTER TABLE billing_adjustments ADD CONSTRAINT billing_adjustments_dispute_id_fkey
      FOREIGN KEY (dispute_id) REFERENCES billing_disputes (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_adjustments VALIDATE CONSTRAINT billing_adjustments_dispute_id_fkey`,
      `ALTER TABLE billing_adjustments ADD CONSTRAINT billing_adjustments_reverses_id_fkey
      FOREIGN KEY (reverses_id) REFERENCES billing_adjustments (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_adjustments VALIDATE CONSTRAINT billing_adjustments_reverses_id_fkey`,
      `ALTER TABLE billing_checkout_attempts ADD CONSTRAINT billing_checkout_attempts_order_id_fkey
      FOREIGN KEY (order_id) REFERENCES billing_orders (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_checkout_attempts VALIDATE CONSTRAINT billing_checkout_attempts_order_id_fkey`,
      `ALTER TABLE billing_commands ADD CONSTRAINT billing_commands_billing_account_id_fkey
      FOREIGN KEY (billing_account_id) REFERENCES billing_accounts (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_commands VALIDATE CONSTRAINT billing_commands_billing_account_id_fkey`,
      `ALTER TABLE billing_commands ADD CONSTRAINT billing_commands_subscription_id_fkey
      FOREIGN KEY (subscription_id) REFERENCES billing_subscriptions (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_commands VALIDATE CONSTRAINT billing_commands_subscription_id_fkey`,
      `ALTER TABLE billing_disputes ADD CONSTRAINT billing_disputes_payment_id_fkey
      FOREIGN KEY (payment_id) REFERENCES billing_payments (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_disputes VALIDATE CONSTRAINT billing_disputes_payment_id_fkey`,
      `ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_billing_account_id_fkey
      FOREIGN KEY (billing_account_id) REFERENCES billing_accounts (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_billing_account_id_fkey`,
      `ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_order_id_fkey
      FOREIGN KEY (order_id) REFERENCES billing_orders (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_order_id_fkey`,
      `ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_payment_id_fkey
      FOREIGN KEY (payment_id) REFERENCES billing_payments (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_payment_id_fkey`,
      `ALTER TABLE billing_orders ADD CONSTRAINT billing_orders_billing_account_id_fkey
      FOREIGN KEY (billing_account_id) REFERENCES billing_accounts (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_orders VALIDATE CONSTRAINT billing_orders_billing_account_id_fkey`,
      `ALTER TABLE billing_orders ADD CONSTRAINT billing_orders_subscription_id_fkey
      FOREIGN KEY (subscription_id) REFERENCES billing_subscriptions (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_orders VALIDATE CONSTRAINT billing_orders_subscription_id_fkey`,
      `ALTER TABLE billing_payments ADD CONSTRAINT billing_payments_billing_account_id_fkey
      FOREIGN KEY (billing_account_id) REFERENCES billing_accounts (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_payments VALIDATE CONSTRAINT billing_payments_billing_account_id_fkey`,
      `ALTER TABLE billing_payments ADD CONSTRAINT billing_payments_order_id_fkey
      FOREIGN KEY (order_id) REFERENCES billing_orders (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_payments VALIDATE CONSTRAINT billing_payments_order_id_fkey`,
      `ALTER TABLE billing_refunds ADD CONSTRAINT billing_refunds_payment_id_fkey
      FOREIGN KEY (payment_id) REFERENCES billing_payments (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_refunds VALIDATE CONSTRAINT billing_refunds_payment_id_fkey`,
      `ALTER TABLE billing_subscriptions ADD CONSTRAINT billing_subscriptions_billing_account_id_fkey
      FOREIGN KEY (billing_account_id) REFERENCES billing_accounts (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_subscriptions VALIDATE CONSTRAINT billing_subscriptions_billing_account_id_fkey`,
      `ALTER TABLE billing_subscriptions ADD CONSTRAINT billing_subscriptions_initial_order_id_fkey
      FOREIGN KEY (initial_order_id) REFERENCES billing_orders (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_subscriptions VALIDATE CONSTRAINT billing_subscriptions_initial_order_id_fkey`,
      `ALTER TABLE billing_subscriptions ADD CONSTRAINT billing_subscriptions_scheduled_command_id_fkey
      FOREIGN KEY (scheduled_command_id) REFERENCES billing_commands (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_subscriptions VALIDATE CONSTRAINT billing_subscriptions_scheduled_command_id_fkey`,
      `ALTER TABLE billing_subscriptions ADD CONSTRAINT billing_subscriptions_processing_command_id_fkey
      FOREIGN KEY (processing_command_id) REFERENCES billing_commands (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_subscriptions VALIDATE CONSTRAINT billing_subscriptions_processing_command_id_fkey`,
      `ALTER TABLE billing_tax_entries ADD CONSTRAINT billing_tax_entries_order_id_fkey
      FOREIGN KEY (order_id) REFERENCES billing_orders (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_tax_entries VALIDATE CONSTRAINT billing_tax_entries_order_id_fkey`,
      `ALTER TABLE billing_tax_entries ADD CONSTRAINT billing_tax_entries_payment_id_fkey
      FOREIGN KEY (payment_id) REFERENCES billing_payments (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_tax_entries VALIDATE CONSTRAINT billing_tax_entries_payment_id_fkey`,
      `ALTER TABLE billing_tax_entries ADD CONSTRAINT billing_tax_entries_refund_id_fkey
      FOREIGN KEY (refund_id) REFERENCES billing_refunds (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_tax_entries VALIDATE CONSTRAINT billing_tax_entries_refund_id_fkey`,
      `ALTER TABLE billing_tax_entries ADD CONSTRAINT billing_tax_entries_dispute_id_fkey
      FOREIGN KEY (dispute_id) REFERENCES billing_disputes (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_tax_entries VALIDATE CONSTRAINT billing_tax_entries_dispute_id_fkey`,
      `ALTER TABLE billing_tax_entries ADD CONSTRAINT billing_tax_entries_reverses_id_fkey
      FOREIGN KEY (reverses_id) REFERENCES billing_tax_entries (id) ON DELETE RESTRICT NOT VALID`,
      `ALTER TABLE billing_tax_entries VALIDATE CONSTRAINT billing_tax_entries_reverses_id_fkey`,
      `CREATE UNIQUE INDEX billing_orders_pending_initial_idx ON billing_orders (billing_account_id)
      WHERE kind = 'initial' AND status = 'pending'`,
      `CREATE UNIQUE INDEX billing_checkout_attempts_open_idx ON billing_checkout_attempts (order_id)
      WHERE status = 'open'`,
      `CREATE UNIQUE INDEX billing_subscriptions_blocking_idx ON billing_subscriptions (billing_account_id)
      WHERE status IN ('incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused')`,
      `CREATE UNIQUE INDEX billing_commands_processing_idx ON billing_commands (subscription_id)
      WHERE state = 'processing'`,
      `CREATE UNIQUE INDEX billing_tax_entries_sale_idx ON billing_tax_entries (payment_id)
      WHERE kind = 'sale'`,
      `CREATE INDEX billing_grants_account_period_idx ON billing_grants (billing_account_id, starts_at, ends_at)`,
      `CREATE INDEX billing_tasks_due_idx ON billing_tasks (next_attempt_at) WHERE state = 'pending'`,
      `CREATE INDEX billing_tasks_lease_idx ON billing_tasks (lease_expires_at) WHERE state = 'running'`,
      `ALTER TABLE admin_audit_logs DROP CONSTRAINT admin_audit_logs_action_check`,
      `ALTER TABLE admin_audit_logs ADD CONSTRAINT admin_audit_logs_action_check
      CHECK (action IN ('quota_override_set', 'quota_override_revoked', 'speech_policy_updated', 'billing_operation')) NOT VALID`,
      `ALTER TABLE admin_audit_logs VALIDATE CONSTRAINT admin_audit_logs_action_check`,
    ],
  },
  {
    id: '0075_last_translation_language',
    statements: [
      `ALTER TABLE user_preferences ADD COLUMN last_translation_language text`,
      `UPDATE user_preferences SET last_translation_language = translation_languages ->> 0`,
    ],
  },
  {
    id: '0076_task_product_mode',
    statements: [
      `ALTER TABLE client_events ADD COLUMN product_mode text
      CHECK (product_mode IS NULL OR (product_mode IN ('dictation', 'translation') AND mode = 'dictation')
        OR (product_mode = 'command' AND mode = 'command'))`,
      `ALTER TABLE client_events ADD COLUMN delivery_intent text
      CHECK (delivery_intent IS NULL OR (delivery_intent IN ('insert', 'replace') AND mode = 'command'))`,
    ],
  },
  {
    id: '0077_asr_attempt_diagnostics',
    statements: [
      `ALTER TABLE client_events ADD COLUMN asr_finish_wait_ms integer CHECK (asr_finish_wait_ms >= 0)`,
      `ALTER TABLE client_events ADD COLUMN asr_finish_result text CHECK (asr_finish_result IS NULL OR asr_finish_result IN ('finalized', 'closed', 'timeout', 'cancelled', 'error'))`,
      `ALTER TABLE client_events ADD COLUMN file_asr_wait_ms integer CHECK (file_asr_wait_ms >= 0)`,
      `ALTER TABLE client_events ADD COLUMN file_asr_failure_step text CHECK (file_asr_failure_step IS NULL OR file_asr_failure_step IN ('prepare', 'grant', 'request', 'complete'))`,
      `ALTER TABLE client_events ADD COLUMN file_asr_result text CHECK (file_asr_result IS NULL OR file_asr_result IN ('succeeded', 'empty', 'recording_empty', 'recording_invalid', 'timeout', 'cancelled', 'rejected', 'unavailable', 'error'))`,
    ],
  },
  {
    id: '0075_store_billing',
    statements: [
      `ALTER TABLE billing_accounts ALTER COLUMN provider_account_id DROP NOT NULL`,
      `ALTER TABLE billing_accounts ADD COLUMN revenuecat_project_id text, ADD COLUMN revenuecat_app_user_id uuid, ADD CONSTRAINT billing_accounts_revenuecat_pair CHECK ((revenuecat_project_id IS NULL) = (revenuecat_app_user_id IS NULL)) NOT VALID`,
      `ALTER TABLE billing_accounts VALIDATE CONSTRAINT billing_accounts_revenuecat_pair`,
      `CREATE TABLE billing_store_subscriptions (
 id uuid PRIMARY KEY, billing_account_id uuid NOT NULL REFERENCES billing_accounts(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK (provider IN ('apple','google_play')),
 environment text NOT NULL CHECK (environment IN ('sandbox','live')),
 project_id text NOT NULL, app_id text NOT NULL, store_app_id text NOT NULL,
 provider_subscription_id text NOT NULL, product_id text NOT NULL, base_plan_id text,
 interval text NOT NULL CHECK (interval IN ('month','year')),
 status text NOT NULL CHECK (status IN ('pending','active','grace','billing_retry','on_hold','paused','expired','revoked')),
 auto_renews boolean, period_starts_at timestamptz, period_ends_at timestamptz, access_expires_at timestamptz,
 pending_product_id text, pending_base_plan_id text, revision bigint NOT NULL DEFAULT 0 CHECK (revision>=0),
 ownership_reference text NOT NULL, observed_at timestamptz NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 UNIQUE (store_app_id,provider,environment,provider_subscription_id)
)`,
      `CREATE TABLE billing_store_transactions (
 id uuid PRIMARY KEY, billing_account_id uuid NOT NULL REFERENCES billing_accounts(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK (provider IN ('apple','google_play')),
 environment text NOT NULL CHECK (environment IN ('sandbox','live')),
 project_id text NOT NULL, app_id text NOT NULL, store_app_id text NOT NULL,
 subscription_id uuid NOT NULL REFERENCES billing_store_subscriptions(id) ON DELETE RESTRICT,
 provider_transaction_id text NOT NULL, original_transaction_id text NOT NULL,
 product_id text NOT NULL, base_plan_id text, interval text NOT NULL CHECK (interval IN ('month','year')),
 seller_entity text NOT NULL, buyer_country text, buyer_subdivision text, currency text,
 amount_minor bigint CHECK (amount_minor>0), estimated_amount_minor bigint CHECK (estimated_amount_minor>=0),
 tax_collected_minor bigint, financial_reference text, purchased_at timestamptz NOT NULL,
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL CHECK (ends_at>starts_at),
 verification_reference text NOT NULL, created_at timestamptz NOT NULL,
 CHECK ((provider='apple' AND seller_entity='deepflywheel_beijing') OR (provider='google_play' AND seller_entity='deepflywheel_hk')),
 UNIQUE (store_app_id,provider,environment,provider_transaction_id)
)`,
      `CREATE TABLE billing_store_purchases (
 id uuid PRIMARY KEY, billing_account_id uuid NOT NULL REFERENCES billing_accounts(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK (provider IN ('apple','google_play')),
 environment text NOT NULL CHECK (environment IN ('sandbox','live')), project_id text NOT NULL, app_id text NOT NULL,
 request_id uuid NOT NULL, request_digest text NOT NULL,
 subscription_id uuid REFERENCES billing_store_subscriptions(id) ON DELETE RESTRICT,
 product_id text NOT NULL, base_plan_id text, interval text NOT NULL CHECK (interval IN ('month','year')),
 terms_version text NOT NULL, refund_policy_version text NOT NULL,
 acceptance_locale text NOT NULL CHECK (acceptance_locale IN ('en-US','zh-CN','zh-TW')),
 accepted_at timestamptz NOT NULL, state text NOT NULL CHECK (state IN ('prepared','pending','fulfilled','expired','attention')),
 expires_at timestamptz NOT NULL, transaction_id uuid REFERENCES billing_store_transactions(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 UNIQUE (billing_account_id,request_id)
)`,
      `CREATE INDEX billing_store_subscriptions_account_idx ON billing_store_subscriptions(billing_account_id)`,
      `CREATE INDEX billing_store_purchases_account_idx ON billing_store_purchases(billing_account_id,state)`,
      `ALTER TABLE billing_grants ALTER COLUMN order_id DROP NOT NULL, ALTER COLUMN payment_id DROP NOT NULL, ADD COLUMN store_transaction_id uuid REFERENCES billing_store_transactions(id) ON DELETE RESTRICT, ADD COLUMN basis text NOT NULL DEFAULT 'payment', ADD COLUMN source_key text NOT NULL DEFAULT ''`,
      `UPDATE billing_grants SET source_key='stripe:payment:'||payment_id::text WHERE source_key=''`,
      `CREATE FUNCTION billing_grant_source_key() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.basis='payment' AND NEW.source_key='' THEN NEW.source_key='stripe:payment:'||NEW.payment_id::text; END IF; RETURN NEW; END $$`,
      `CREATE TRIGGER billing_grant_source_key BEFORE INSERT ON billing_grants FOR EACH ROW EXECUTE FUNCTION billing_grant_source_key()`,
      `ALTER TABLE billing_grants DROP CONSTRAINT billing_grants_provider_check, DROP CONSTRAINT billing_grants_seller_entity_check`,
      `ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_provider_check CHECK (provider IN ('stripe','apple','google_play')) NOT VALID, ADD CONSTRAINT billing_grants_seller_entity_check CHECK (seller_entity IN ('deepflywheel_hk','deepflywheel_beijing')) NOT VALID, ADD CONSTRAINT billing_grants_basis_check CHECK ((basis='payment' AND payment_id IS NOT NULL AND order_id IS NOT NULL AND store_transaction_id IS NULL) OR (basis IN ('store_transaction','store_extension') AND payment_id IS NULL AND order_id IS NULL AND store_transaction_id IS NOT NULL)) NOT VALID`,
      `ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_provider_check`,
      `ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_seller_entity_check`,
      `ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_basis_check`,
      `ALTER TABLE billing_adjustments DROP CONSTRAINT billing_adjustments_check, ADD COLUMN store_transaction_id uuid REFERENCES billing_store_transactions(id) ON DELETE RESTRICT`,
      `ALTER TABLE billing_adjustments ADD CONSTRAINT billing_adjustments_source_check CHECK ((refund_id IS NOT NULL)::int+(dispute_id IS NOT NULL)::int+(store_transaction_id IS NOT NULL)::int=1) NOT VALID`,
      `ALTER TABLE billing_adjustments VALIDATE CONSTRAINT billing_adjustments_source_check`,
      `ALTER TABLE billing_events ADD COLUMN app_id text, ADD COLUMN related_app_user_ids text[] NOT NULL DEFAULT '{}'`,
      `ALTER TABLE billing_events DROP CONSTRAINT billing_events_object_type_check, DROP CONSTRAINT billing_events_provider_check`,
      `ALTER TABLE billing_events ADD CONSTRAINT billing_events_object_type_check CHECK (object_type IN ('checkout','invoice','subscription','schedule','refund','dispute','unknown','revenuecat_customer')) NOT VALID, ADD CONSTRAINT billing_events_provider_check CHECK (provider IN ('stripe','revenuecat')) NOT VALID`,
      `ALTER TABLE billing_events VALIDATE CONSTRAINT billing_events_object_type_check`,
      `ALTER TABLE billing_events VALIDATE CONSTRAINT billing_events_provider_check`,
      `ALTER TABLE billing_tasks DROP CONSTRAINT billing_tasks_kind_check`,
      `ALTER TABLE billing_tasks ADD CONSTRAINT billing_tasks_kind_check CHECK (kind IN ('order','subscription','command','refund','dispute','event','daily_reconciliation','store_account','store_purchase','stripe_export','store_reconciliation')) NOT VALID`,
      `ALTER TABLE billing_tasks VALIDATE CONSTRAINT billing_tasks_kind_check`,
    ],
  },
  {
    id: '0076_store_billing_indexes',
    concurrent: true,
    statements: [
      `CREATE UNIQUE INDEX CONCURRENTLY billing_accounts_revenuecat_identity ON billing_accounts(revenuecat_project_id,revenuecat_app_user_id)`,
      `CREATE UNIQUE INDEX CONCURRENTLY billing_grants_source_key_key ON billing_grants(source_key)`,
      `CREATE UNIQUE INDEX CONCURRENTLY billing_events_provider_identity ON billing_events(provider,environment,provider_account_id,provider_event_id)`,
    ],
  },
  {
    id: '0077_store_billing_constraints',
    statements: [
      `ALTER TABLE billing_accounts ADD CONSTRAINT billing_accounts_revenuecat_identity UNIQUE USING INDEX billing_accounts_revenuecat_identity`,
      `ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_source_key_key UNIQUE USING INDEX billing_grants_source_key_key`,
      `ALTER TABLE billing_events ADD CONSTRAINT billing_events_provider_identity UNIQUE USING INDEX billing_events_provider_identity`,
      `ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_basis_enum CHECK (basis IN ('payment','store_transaction','store_extension')) NOT VALID`,
      `ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_basis_enum`,
      `ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_source_nonempty CHECK (source_key<>'') NOT VALID`,
      `ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_source_nonempty`,
      `ALTER TABLE billing_store_transactions ADD CONSTRAINT billing_store_transactions_seller_enum CHECK (seller_entity IN ('deepflywheel_hk','deepflywheel_beijing')) NOT VALID`,
      `ALTER TABLE billing_store_transactions VALIDATE CONSTRAINT billing_store_transactions_seller_enum`,
      `ALTER TABLE billing_tasks DROP CONSTRAINT billing_tasks_last_error_check`,
      `ALTER TABLE billing_tasks ADD CONSTRAINT billing_tasks_last_error_check CHECK (last_error IN ('provider_unavailable','reference_mismatch','catalog_drift','tax_unknown','refund_decision_required','lease_lost','ownership_conflict','duplicate_subscription','unknown_financials')) NOT VALID`,
      `ALTER TABLE billing_tasks VALIDATE CONSTRAINT billing_tasks_last_error_check`,
    ],
  },
  {
    id: '0078_store_ownership_transfers',
    statements: [
      `CREATE TABLE billing_store_ownership_transfers (
      id uuid PRIMARY KEY,
      subscription_id uuid NOT NULL REFERENCES billing_store_subscriptions(id) ON DELETE RESTRICT,
      subscription_revision bigint NOT NULL CHECK (subscription_revision>=1),
      from_account_id uuid NOT NULL REFERENCES billing_accounts(id) ON DELETE RESTRICT,
      to_account_id uuid NOT NULL REFERENCES billing_accounts(id) ON DELETE RESTRICT,
      environment text NOT NULL CHECK (environment IN ('sandbox','live')),
      project_id text NOT NULL,
      verification_reference text NOT NULL,
      created_at timestamptz NOT NULL,
      UNIQUE(subscription_id,subscription_revision),
      CHECK(from_account_id<>to_account_id)
    )`,
      `CREATE INDEX billing_store_ownership_from ON billing_store_ownership_transfers(from_account_id)`,
      `CREATE INDEX billing_store_ownership_to ON billing_store_ownership_transfers(to_account_id)`,
    ],
  },
  {
    id: '0079_store_task_rerun',
    statements: [
      `ALTER TABLE billing_tasks ADD COLUMN rerun_requested boolean NOT NULL DEFAULT false`,
    ],
  },
  {
    id: '0080_qwen_3_8_flash',
    statements: [
      // Beijing Non-Thinking Mode; Implicit cache read 20%, write estimated mapping for normal inputs, no explicit cache enabled.
      `INSERT INTO model_prices
      (id, capability, model, unit, input_usd_micros_per_million,
       cache_read_input_usd_micros_per_million, cache_write_input_usd_micros_per_million,
       output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES ('39f7570d-e4a6-4eca-9b0f-b12f942c1b60', 'llm', 'qwen3.8-flash', 'token',
       113000, 22600, 113000, 382000, NULL,
       'https://www.alibabacloud.com/help/en/model-studio/model-pricing', '2026-11-11T00:00:00+08:00', now())`,
    ],
  },
  {
    id: '0080_store_purchase_attempts',
    statements: [
      `ALTER TABLE billing_store_purchases ADD COLUMN attempt_id uuid, ADD COLUMN attempt_expires_at timestamptz, ADD COLUMN resume_count integer NOT NULL DEFAULT 0 CHECK (resume_count>=0)`,
    ],
  },
  {
    id: '0081_qwen_3_8_flash_us',
    statements: [
      // U.S. domestic reasoning original price; only additional charge, the old Beijing price and the settled snapshot remain unchanged.
      `INSERT INTO model_prices
      (id, capability, model, unit, input_usd_micros_per_million,
       cache_read_input_usd_micros_per_million, cache_write_input_usd_micros_per_million,
       output_usd_micros_per_million, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES ('9a4cc418-e4f8-4a1c-a74c-1c24a436b9f5', 'llm', 'qwen3.8-flash', 'token',
       150000, 16000, 150000, 470000, NULL,
       'https://www.alibabacloud.com/help/en/model-studio/qwen3-8-flash', '2026-11-12T00:00:00+08:00', now())`,
    ],
  },
  {
    id: '0081_store_plan_changes',
    statements: [
      `CREATE TABLE billing_store_plan_changes (
      id uuid PRIMARY KEY,
      subscription_id uuid NOT NULL REFERENCES billing_store_subscriptions(id) ON DELETE RESTRICT,
      billing_account_id uuid NOT NULL REFERENCES billing_accounts(id) ON DELETE RESTRICT,
      target_product_id text NOT NULL,
      original_app_user_id text NOT NULL,
      effective_after timestamptz NOT NULL,
      observed_at timestamptz NOT NULL,
      state text NOT NULL CHECK (state IN ('pending','cancelled','fulfilled')),
      transaction_id uuid REFERENCES billing_store_transactions(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL
    )`,
      `CREATE UNIQUE INDEX billing_store_plan_change_pending ON billing_store_plan_changes(subscription_id) WHERE state='pending'`,
      `CREATE UNIQUE INDEX billing_store_plan_change_transaction ON billing_store_plan_changes(transaction_id) WHERE transaction_id IS NOT NULL`,
    ],
  },
  {
    id: '0082_enterprise_inquiries',
    statements: [
      `ALTER TABLE sessions ADD COLUMN admin_scope boolean NOT NULL DEFAULT false`,
      `CREATE TABLE enterprise_inquiries (
       id uuid PRIMARY KEY,
       work_email text NOT NULL,
       company_name text NOT NULL,
       company_size text NOT NULL CHECK (company_size IN ('1-10', '11-50', '51-200', '201-1000', '1001+')),
       expected_users text NOT NULL CHECK (expected_users IN ('1-10', '11-50', '51-200', '201+')),
       job_title text NOT NULL,
       message text NOT NULL,
       locale text NOT NULL CHECK (locale IN ('zh-CN', 'zh-TW', 'en-US')),
       created_at timestamptz NOT NULL DEFAULT now()
     )`,
      `CREATE INDEX enterprise_inquiries_created_at_idx ON enterprise_inquiries (created_at DESC, id DESC)`,
      `CREATE INDEX enterprise_inquiries_email_created_at_idx ON enterprise_inquiries (work_email, created_at DESC)`,
    ],
  },
  {
    id: '0083_retire_quota_overrides',
    statements: [
      // Old process reading during empty table compatibility release period; old code reconstruction and overwriting are prohibited, and historical operation records are retained as they are.
      `LOCK TABLE quota_overrides IN SHARE ROW EXCLUSIVE MODE`,
      `DELETE FROM quota_overrides`,
      `CREATE FUNCTION reject_retired_quota_override() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'quota overrides have been retired' USING ERRCODE = '55000'; END
     $$`,
      `CREATE TRIGGER quota_overrides_retired BEFORE INSERT OR UPDATE ON quota_overrides
       FOR EACH ROW EXECUTE FUNCTION reject_retired_quota_override()`,
    ],
  },
  {
    id: '0084_feedback',
    statements: [
      // User-sent historical feedback; recordings are stored in object storage, with only status and byte count recorded here.
      `CREATE TABLE feedback (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message text NOT NULL,
      entry_json jsonb NOT NULL,
      environment_json jsonb NOT NULL,
      platform text NOT NULL,
      client_version text NOT NULL,
      mode text,
      entry_status text,
      audio_state text NOT NULL CHECK (audio_state IN ('none', 'pending', 'attached')),
      audio_bytes integer,
      status text NOT NULL CHECK (status IN ('open', 'resolved')),
      resolved_at timestamptz,
      resolved_by_email text,
      created_at timestamptz NOT NULL
    )`,
      `CREATE INDEX idx_feedback_created ON feedback(created_at DESC, id DESC)`,
      `CREATE INDEX idx_feedback_user_created ON feedback(user_id, created_at DESC)`,
      // To be cleared: The deletion of lines and the deletion of objects are not in the same transaction. This table ensures that the deletion is completed eventually.
      `CREATE TABLE feedback_audio_purges (
      object_key text PRIMARY KEY,
      created_at timestamptz NOT NULL
    )`,
      `ALTER TABLE admin_audit_logs DROP CONSTRAINT admin_audit_logs_action_check`,
      `ALTER TABLE admin_audit_logs ADD CONSTRAINT admin_audit_logs_action_check
      CHECK (action IN ('quota_override_set', 'quota_override_revoked', 'speech_policy_updated', 'billing_operation', 'feedback_audio_accessed', 'feedback_deleted')) NOT VALID`,
      `ALTER TABLE admin_audit_logs VALIDATE CONSTRAINT admin_audit_logs_action_check`,
    ],
  },
  {
    id: '0085_speech_run_ticket_warm_slot',
    statements: [
      // Preheating tank and replacement time: The new preheating in the same tank no longer returns the old tickets.
      // Old bills are reclassified as replaced and counted separately; both columns can be empty, with the old rows and cold issuance remaining empty.
      `ALTER TABLE speech_run_tickets ADD COLUMN warm_slot text`,
      // No index creation: Only unexpired rows (within ten minutes) are listed in the table. Filtering by account has been handled by idx_speech_run_tickets_user.
      `ALTER TABLE speech_run_tickets ADD COLUMN superseded_at timestamptz`,
    ],
  },
  {
    id: '0086_realtime_asr_diagnostics',
    statements: [
      // The incremental nullable columns retain the unknown states of the old clients and historical samples.
      `ALTER TABLE client_events ADD COLUMN realtime_asr_result text CHECK (realtime_asr_result IS NULL OR realtime_asr_result IN ('succeeded', 'empty', 'error', 'timeout', 'rejected', 'incomplete', 'cancelled', 'superseded', 'not_attempted'))`,
      `ALTER TABLE client_events ADD COLUMN realtime_asr_failure_step text CHECK (realtime_asr_failure_step IS NULL OR realtime_asr_failure_step IN ('prepare', 'grant', 'connect', 'stream', 'finish'))`,
    ],
  },
  {
    id: '0087_realtime_quota_period',
    statements: [
      `ALTER TABLE usage_records ADD COLUMN realtime_period_start timestamptz, ADD COLUMN realtime_run_id uuid`,
      `ALTER TABLE speech_run_tickets ADD COLUMN continuation_from_hash text, ADD COLUMN retain_until timestamptz`,
    ],
  },
  {
    id: '0088_realtime_quota_indexes',
    concurrent: true,
    statements: [
      `CREATE UNIQUE INDEX CONCURRENTLY usage_records_realtime_run_key ON usage_records(user_id, realtime_run_id)`,
      `CREATE INDEX CONCURRENTLY idx_usage_records_realtime_period ON usage_records(user_id, realtime_period_start) WHERE realtime_period_start IS NOT NULL`,
      `CREATE UNIQUE INDEX CONCURRENTLY speech_run_tickets_continuation_from_key ON speech_run_tickets(continuation_from_hash)`,
    ],
  },
  {
    id: '0089_realtime_quota_constraints',
    statements: [
      `ALTER TABLE usage_records ADD CONSTRAINT usage_records_realtime_run_key UNIQUE USING INDEX usage_records_realtime_run_key`,
      `ALTER TABLE speech_run_tickets ADD CONSTRAINT speech_run_tickets_continuation_from_key UNIQUE USING INDEX speech_run_tickets_continuation_from_key`,
    ],
  },
  {
    id: '0090_client_version_policies',
    statements: [
      `CREATE TABLE client_version_policies (
      kind text PRIMARY KEY CHECK (kind IN ('pressay-macos','pressay-windows','pressay-ios','pressay-android-play','pressay-android-direct')),
      minimum_version text NOT NULL,
      recommended_version text NOT NULL
    )`,
      `INSERT INTO client_version_policies (kind, minimum_version, recommended_version)
       SELECT key, value->>'minimumVersion', value->>'recommendedVersion'
       FROM jsonb_each(current_setting('pressay.client_policy_import')::jsonb)`,
    ],
  },
  {
    id: '0091_account_context_keys',
    statements: [
      `ALTER TABLE users ADD COLUMN encryption_public_key text, ADD COLUMN encryption_private_key text,
       ADD CONSTRAINT users_encryption_key_pair CHECK ((encryption_public_key IS NULL) = (encryption_private_key IS NULL)) NOT VALID`,
    ],
  },
  {
    id: '0092_validate_account_context_keys',
    statements: [`ALTER TABLE users VALIDATE CONSTRAINT users_encryption_key_pair`],
  },
  { id: '0093_billing_account_deletion', statements: expandBillingAccountDeletion },
  { id: '0094_validate_billing_account_deletion', statements: validateBillingAccountDeletion },
  {
    id: '0095_billing_http_rate_limits',
    statements: [
      `CREATE TABLE billing_http_rate_limits (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      minute timestamptz NOT NULL,
      used integer NOT NULL CHECK (used > 0),
      PRIMARY KEY (user_id, minute)
    )`,
      `CREATE INDEX billing_http_rate_limits_minute_idx ON billing_http_rate_limits (minute)`,
    ],
  },
  { id: '0096_billing_transactions', statements: expandBillingTransactions },
  { id: '0097_validate_billing_transactions', statements: validateBillingTransactions },
  { id: '0098_billing_transaction_ids', statements: expandBillingTransactionIds },
  { id: '0099_backfill_billing_transaction_ids', statements: backfillBillingTransactionIds },
  {
    id: '0100_index_billing_transaction_ids',
    concurrent: true,
    statements: indexBillingTransactionIds,
  },
  { id: '0101_validate_billing_transaction_ids', statements: validateBillingTransactionIds },
  {
    id: '0102_elevenlabs_file_asr_price_2026_11',
    statements: [
      // Starting from November 17, the basic price for batch transcription is 0.20 USD/hour; the keyterms page price is 0.05 USD/hour. The interface documentation still incurs an additional charge of 20%, with the higher value serving as a conservative upper limit.
      // Only additional items; the old price and settled snapshot remain unchanged.
      `INSERT INTO model_prices
      (id, capability, model, unit, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
      ('96f9c1fb-fa42-42ca-8d70-5e1a5169eb2d', 'asr', 'scribe_v2', 'audio_hour', 250000,
       'https://elevenlabs.io/pricing/api', '2026-11-17T00:00:00Z', now())`,
    ],
  },
  {
    id: '0103_segmented_speech_runs',
    statements: [
      `CREATE TABLE segmented_speech_runs (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      run_id UUID NOT NULL,
      stopped_at TIMESTAMPTZ NOT NULL,
      tail_started_at TIMESTAMPTZ,
      command_started_at TIMESTAMPTZ,
      PRIMARY KEY (user_id, run_id)
    )`,
      'CREATE INDEX segmented_speech_runs_stopped_at ON segmented_speech_runs (stopped_at)',
    ],
  },
  {
    id: '0104_speech_grant_pool',
    statements: [
      `CREATE TABLE speech_grant_pools (
      provider TEXT PRIMARY KEY,
      state JSONB NOT NULL
    )`,
    ],
  },
  {
    id: '0105_feature_flags',
    statements: [
      `CREATE TABLE feature_flags (
      key text PRIMARY KEY,
      enabled boolean NOT NULL
    )`,
      `INSERT INTO feature_flags (key, enabled) VALUES ('desktopOnboardingSurvey', false)`,
      `ALTER TABLE admin_audit_logs DROP CONSTRAINT admin_audit_logs_action_check`,
      `ALTER TABLE admin_audit_logs ADD CONSTRAINT admin_audit_logs_action_check
      CHECK (action IN ('quota_override_set', 'quota_override_revoked', 'speech_policy_updated', 'billing_operation',
        'feedback_audio_accessed', 'feedback_deleted', 'feature_flag_updated')) NOT VALID`,
      `ALTER TABLE admin_audit_logs VALIDATE CONSTRAINT admin_audit_logs_action_check`,
    ],
  },
  {
    id: '0106_client_version_policies_harmony',
    statements: [
      // HarmonyOS joins version governance as its own channel; its line starts at 0.0.0 and blocks nothing until raised in Admin.
      `ALTER TABLE client_version_policies DROP CONSTRAINT client_version_policies_kind_check`,
      `ALTER TABLE client_version_policies ADD CONSTRAINT client_version_policies_kind_check
      CHECK (kind IN ('pressay-macos','pressay-windows','pressay-ios','pressay-android-play','pressay-android-direct','pressay-harmony')) NOT VALID`,
      `ALTER TABLE client_version_policies VALIDATE CONSTRAINT client_version_policies_kind_check`,
      `INSERT INTO client_version_policies (kind, minimum_version, recommended_version)
     VALUES ('pressay-harmony', '0.0.0', '0.0.0')
     ON CONFLICT (kind) DO NOTHING`,
    ],
  },
  {
    id: '0107_realtime_grant_wait',
    statements: [
      // Client-perceived realtime ticket wait and attempt count (hedged resends): the samples that tune the hedge
      // delay. Nullable: old clients, warm-slot hits and runs that never asked for a ticket stay unknown.
      `ALTER TABLE client_events ADD COLUMN realtime_grant_wait_ms integer CHECK (realtime_grant_wait_ms >= 0)`,
      `ALTER TABLE client_events ADD COLUMN realtime_grant_attempts integer CHECK (realtime_grant_attempts >= 1 AND realtime_grant_attempts <= 3)`,
    ],
  },
  {
    id: '0108_soniox_realtime_v6_price',
    statements: [
      // Soniox bills by token. Use its published approximate hourly rate for duration-based metering.
      `INSERT INTO model_prices
      (id, capability, model, unit, usd_micros_per_unit, source_url, effective_at, created_at)
     VALUES
      ('1f50fc19-d811-4417-90b3-546c72ba9bb5', 'asr', 'stt-rt-v6', 'audio_hour', 120000,
       'https://soniox.com/pricing', '2026-11-03T00:00:00Z', now())`,
    ],
  },
  {
    id: '0109_account_avatar',
    statements: [
      'ALTER TABLE oauth_flows ADD COLUMN picture_url text',
      `ALTER TABLE users ADD COLUMN avatar_url text, ADD COLUMN avatar_version text,
 ADD COLUMN avatar_bytes bytea, ADD COLUMN avatar_checked_at timestamptz`,
    ],
  },
  {
    id: '0110_punctuation_style',
    statements: [
      `ALTER TABLE user_preferences ADD COLUMN punctuation_style text NOT NULL DEFAULT 'smart'
         CHECK (punctuation_style IN ('smart', 'omitFinalPeriod', 'full'))`,
    ],
  },
  {
    id: '0111_deletion_auth',
    statements: [
      `ALTER TABLE sessions ADD COLUMN auth_method text CHECK(auth_method IN ('email_otp','google','apple')), ADD COLUMN deletion_hash text, ADD COLUMN deletion_expires_at timestamptz`,
      `ALTER TABLE handoff_tickets ADD COLUMN auth_method text CHECK(auth_method IN ('email_otp','google','apple'))`,
    ],
  },
  {
    id: '0112_contract_billing_commands',
    contract: 'retired-billing-commands',
    statements: contractBillingCommands,
  },
  {
    id: '0113_contract_transaction_names',
    contract: 'billing-transaction-table-names',
    statements: contractBillingTableNames,
  },
  {
    id: '0114_contract_quota_overrides',
    contract: 'retired-quota-overrides',
    statements: [
      'LOCK TABLE quota_overrides IN ACCESS EXCLUSIVE MODE',
      `DO $$ BEGIN
         IF EXISTS (SELECT 1 FROM quota_overrides) THEN
           RAISE EXCEPTION 'Unexpected rows in retired quota_overrides';
         END IF;
       END $$`,
      'DROP TABLE quota_overrides',
      'DROP FUNCTION reject_retired_quota_override()',
    ],
  },
  {
    id: '0115_contract_segmented_command_claim',
    contract: 'retired-segmented-command-claim',
    statements: ['ALTER TABLE segmented_speech_runs DROP COLUMN command_started_at'],
  },
  {
    id: '0116_feedback_audio_recheck',
    statements: [`ALTER TABLE feedback_audio_purges ADD COLUMN recheck_at timestamptz`],
  },
  {
    id: '0117_command_execution_lease',
    statements: [
      `ALTER TABLE command_requests ADD COLUMN execution_id uuid, ADD COLUMN lease_until timestamptz`,
    ],
  },
  {
    id: '0118_pending_usage_settlement',
    statements: [
      `CREATE TABLE pending_usage_settlements (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 request_id text NOT NULL, usage_json jsonb NOT NULL,
 retry_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id, request_id)
)`,
    ],
  },
  {
    id: '0119_account_deletion_receipts',
    statements: [
      `CREATE TABLE account_deletion_receipts (
 token_hash text PRIMARY KEY, deleted_at timestamptz NOT NULL DEFAULT now()
)`,
    ],
  },
  {
    id: '0120_privacy_notice_deliveries',
    statements: [
      `CREATE TABLE privacy_notice_deliveries (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        policy_version text NOT NULL,
        locale text NOT NULL CHECK (locale IN ('en-US', 'zh-CN', 'zh-TW')),
        claimed_at timestamptz NOT NULL DEFAULT now(),
        provider_accepted_at timestamptz,
        PRIMARY KEY (user_id, policy_version)
      )`,
    ],
  },
  {
    id: '0121_otp_delivery_purpose',
    statements: [
      `ALTER TABLE email_otp_challenges ADD COLUMN delivery_purpose text
        CHECK (delivery_purpose IN ('login', 'delete_account', 'neutral'))`,
    ],
  },
  {
    id: '0122_speech_trace',
    statements: [`ALTER TABLE client_events ADD COLUMN speech_trace jsonb`],
  },
  {
    id: '0123_run_diagnostics',
    statements: [`ALTER TABLE client_events ADD COLUMN run_diagnostics jsonb`],
  },
  {
    id: '0124_speech_credential_identity',
    statements: [
      `ALTER TABLE speech_run_tickets
      ADD COLUMN budget_until timestamptz,
      ADD COLUMN active_until timestamptz,
      ADD COLUMN active_root text,
      ADD COLUMN grant_id text,
      ADD COLUMN grant_scope text,
      ADD COLUMN sealed_grant text,
      ADD COLUMN is_file boolean NOT NULL DEFAULT false,
      ADD COLUMN is_reservation boolean NOT NULL DEFAULT false`,
    ],
  },
];

// Advisory Lock ensures that only one process performs migration when multiple instances start concurrently; namespace is derived from product number A0004.
const MIGRATIONS_ADVISORY_LOCK_NAMESPACE = 740004;
const MIGRATIONS_ADVISORY_LOCK_KEY = 1;

/**
 * Migration lock wait limit. DDL operations wait for locks after long queries, affecting all online requests afterward.
 * Get stuck in the lock queue; failure occurs immediately if no table lock is obtained. Publishing reverts to the old revision with a "Migration Failed" message. Advisory lock only during migration.
 * Executors are mutually exclusive and do not block online requests. The waiting limit can be relaxed to a length that can be processed by multiple instances starting concurrently.
 */
export const MIGRATION_LOCK_TIMEOUT = '5s';
export const MIGRATION_STATEMENT_TIMEOUT = '60s';
export const CONCURRENT_INDEX_STATEMENT_TIMEOUT = '30min';
const MIGRATION_ADVISORY_LOCK_TIMEOUT = '120s';

export const PRESSAY_SCHEMA_INCOMPATIBLE_CODE = 'DF_PRESSAY_SCHEMA_INCOMPATIBLE' as const;

export class PressaySchemaIncompatibleError extends Error {
  readonly code = PRESSAY_SCHEMA_INCOMPATIBLE_CODE;

  constructor(detail: string) {
    super(`Pressay 数据库 schema 与当前迁移注册表不兼容：${detail}`);
    this.name = 'PressaySchemaIncompatibleError';
  }
}

function migrationChecksum(migration: Migration): string {
  return createHash('sha256').update(JSON.stringify(migration.statements)).digest('hex');
}

/** The id of the task that executes all pending tasks and returns this execution; only the lock holder actually executes during multi-instance concurrent calls. */
export async function runPostgresMigrations(
  pool: Pool,
  migrations: readonly Migration[] = POSTGRES_MIGRATIONS,
): Promise<readonly string[]> {
  const client = await pool.connect();
  try {
    // Session-level lock instead of transaction-level lock: Each migration maintains its own independent transaction.
    await client.query(`SET lock_timeout = '${MIGRATION_ADVISORY_LOCK_TIMEOUT}'`);
    await client.query('SELECT pg_advisory_lock($1, $2)', [
      MIGRATIONS_ADVISORY_LOCK_NAMESPACE,
      MIGRATIONS_ADVISORY_LOCK_KEY,
    ]);
    try {
      await client.query(`SET lock_timeout = '${MIGRATION_LOCK_TIMEOUT}'`);
      await client.query(`SET statement_timeout = '${MIGRATION_STATEMENT_TIMEOUT}'`);
      return await applyPendingMigrations(client, migrations);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1, $2)', [
        MIGRATIONS_ADVISORY_LOCK_NAMESPACE,
        MIGRATIONS_ADVISORY_LOCK_KEY,
      ]);
    }
  } finally {
    // Connect back to the pool for business query reuse: Timeout during migration period must not be carried out.
    try {
      await client.query('RESET lock_timeout');
      await client.query('RESET statement_timeout');
    } catch {
      // Connection discarded by pool when unavailable, no need to restore.
    }
    client.release();
  }
}

/**
 * Only list the migrations to be performed, without creating tables, checking checksum, or executing any migrations.
 *
 * The publisher determines whether the migration will be executed during this release and records the pre-migration snapshot in the evidence.
 * (the release procedure "Container Release Transaction").
 */
export async function listPendingPostgresMigrations(pool: Pool): Promise<readonly string[]> {
  const client = await pool.connect();
  try {
    const registryExists = await client.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'schema_migrations'`,
    );
    if (registryExists.rows.length === 0)
      return POSTGRES_MIGRATIONS.map((migration) => migration.id);
    const checksumColumn = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'schema_migrations'
         AND column_name = 'checksum'`,
    );
    const hasChecksum = checksumColumn.rows.length > 0;
    const existing = await client.query<{ checksum: string | null; id: string }>(
      hasChecksum
        ? 'SELECT id, checksum FROM schema_migrations'
        : 'SELECT id, NULL AS checksum FROM schema_migrations',
    );
    const applied = new Map(existing.rows.map((row) => [row.id, row.checksum]));
    noteNewerMigrations(assertRegistryCompatible(applied, registeredChecksums(), hasChecksum));
    return POSTGRES_MIGRATIONS.filter((migration) => !applied.has(migration.id)).map(
      (migration) => migration.id,
    );
  } finally {
    client.release();
  }
}

function registeredChecksums(
  migrations: readonly Migration[] = POSTGRES_MIGRATIONS,
): Map<string, string> {
  return new Map(migrations.map((migration) => [migration.id, migrationChecksum(migration)]));
}

/**
 * Compatibility determination between registration form and current registration table.
 *
 * The zero-disruption requirement requires that old tasks continue to run as usual after the new migration is implemented: Unknown id, as long as it is all arranged after the last id in the current registry.
 * And since each ID in the current registry has been executed, it is considered a backward-compatible migration that has been updated, allowing these IDs to be run and returned.
 * Unknown id is sandwiched between known ids, the current registry has unexecuted ids while the update migration has been executed, or the checksum of known ids has drifted.
 * All cases cannot prove the source of the structure, thus rejected.
 */
function assertRegistryCompatible(
  applied: ReadonlyMap<string, string | null>,
  registered: ReadonlyMap<string, string>,
  verifyChecksums: boolean,
): readonly string[] {
  const unknown = [...applied.keys()].filter((id) => !registered.has(id)).sort();
  if (unknown.length > 0) {
    const latest = [...registered.keys()].sort().at(-1) ?? '';
    const interleaved = unknown.filter((id) => id <= latest);
    if (interleaved.length > 0) {
      throw new PressaySchemaIncompatibleError(
        'schema_migrations 记录了当前注册表不存在的 id（' + interleaved.join(', ') + '）',
      );
    }
    const skipped = [...registered.keys()].filter((id) => !applied.has(id));
    if (skipped.length > 0) {
      throw new PressaySchemaIncompatibleError(
        '更新版本的迁移（' +
          unknown.join(', ') +
          '）已执行，但当前注册表的 ' +
          skipped.join(', ') +
          ' 尚未执行',
      );
    }
  }
  if (verifyChecksums) {
    for (const [id, checksum] of applied) {
      if (registered.has(id) && checksum !== registered.get(id)) {
        throw new PressaySchemaIncompatibleError(
          '已登记迁移 ' + id + ' 的 checksum 与当前代码不匹配',
        );
      }
    }
  }
  return unknown;
}

function noteNewerMigrations(newer: readonly string[]): void {
  if (newer.length === 0) return;
  logServerEvent('warn', {
    eventName: 'database.migrations.newer_applied',
    attrs: { migration_ids: newer.join(','), migration_count: newer.length },
  });
}

async function applyPendingMigrations(
  client: PoolClient,
  migrations: readonly Migration[],
): Promise<readonly string[]> {
  const registryExists = await client.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = 'schema_migrations'`,
  );
  if (registryExists.rows.length === 0) {
    await client.query(
      `CREATE TABLE schema_migrations (
         id text PRIMARY KEY,
         checksum text NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
  }

  const registered = registeredChecksums(migrations);
  const checksumColumn = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'schema_migrations'
       AND column_name = 'checksum'`,
  );

  // The production registration table for version 0.8 does not have a checksum. It is only atomicly populated when all IDs belong to the current immutable history.
  // Any unknown ID will be rejected immediately, and no structure that cannot be proven to be authentic will be masqueraded as trusted history.
  if (checksumColumn.rows.length === 0) {
    const legacy = await client.query<{ id: string }>('SELECT id FROM schema_migrations');
    const unknown = legacy.rows
      .map((row) => row.id)
      .filter((id) => !registered.has(id))
      .sort();
    if (unknown.length > 0) {
      throw new PressaySchemaIncompatibleError(
        '无 checksum 的登记表包含未知 id（' + unknown.join(', ') + '）',
      );
    }

    await client.query('BEGIN');
    try {
      await client.query('ALTER TABLE schema_migrations ADD COLUMN checksum text');
      for (const row of legacy.rows) {
        await client.query('UPDATE schema_migrations SET checksum = $1 WHERE id = $2', [
          registered.get(row.id),
          row.id,
        ]);
      }
      await client.query('ALTER TABLE schema_migrations ALTER COLUMN checksum SET NOT NULL');
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Rollback fails, retaining the original migration error.
      }
      throw error;
    }
  }

  const existing = await client.query<{ checksum: string | null; id: string }>(
    'SELECT id, checksum FROM schema_migrations',
  );
  const applied = new Map(existing.rows.map((row) => [row.id, row.checksum]));
  noteNewerMigrations(assertRegistryCompatible(applied, registered, true));

  const executed: string[] = [];
  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    const checksum = registered.get(migration.id);
    if (checksum === undefined) throw new Error('迁移 ' + migration.id + ' 未生成 checksum');
    if (migration.concurrent) {
      await applyConcurrentMigration(client, migration, checksum);
      executed.push(migration.id);
      continue;
    }
    await client.query('BEGIN');
    try {
      // The old configuration is read only during the first execution of 0090, and the data is submitted together with the migration registration.
      if (migration.id === '0090_client_version_policies') {
        const table = parseClientPolicyTable(process.env['DF_CLIENT_POLICY'] ?? '{}');
        await client.query("SELECT set_config('pressay.client_policy_import', $1, true)", [
          JSON.stringify(table),
        ]);
      }
      for (const statement of migration.statements) await client.query(statement);
      await client.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        migration.id,
        checksum,
      ]);
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Rollback fails, retaining the original migration error.
      }
      throw new Error('迁移 ' + migration.id + ' 执行失败：' + String(error));
    }
    executed.push(migration.id);
  }
  return executed;
}

const CONCURRENT_INDEX = /^(CREATE\s+(UNIQUE\s+)?INDEX|DROP\s+INDEX)\s+CONCURRENTLY\b/iu;
const CREATED_INDEX_NAME =
  /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[\w.]+"?)/iu;

/**
 * Non-transaction index migration: Execute item by item, register only after all are successful. Failure to create an index during a concurrent process may result in invalid indexes remaining.
 * During rerun, IF NOT EXISTS is treated as if it already exists. If it fails, the invalid index left by this statement is first deleted, and then the original error is raised.
 */
async function applyConcurrentMigration(
  client: PoolClient,
  migration: Migration,
  checksum: string,
): Promise<void> {
  await client.query(`SET statement_timeout = '${CONCURRENT_INDEX_STATEMENT_TIMEOUT}'`);
  try {
    for (const statement of migration.statements) {
      if (!CONCURRENT_INDEX.test(statement.trim())) {
        throw new Error(
          '迁移 ' + migration.id + ' 标记为 concurrent，只允许 CONCURRENTLY 建删索引',
        );
      }
      try {
        await client.query(statement);
      } catch (error) {
        const name = CREATED_INDEX_NAME.exec(statement.trim())?.[1];
        if (name) {
          const invalid = await client.query(
            `SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
             WHERE c.relname = $1 AND NOT i.indisvalid`,
            [name.replaceAll('"', '').split('.').at(-1)],
          );
          if (invalid.rows.length > 0)
            await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
        }
        throw new Error('迁移 ' + migration.id + ' 执行失败：' + String(error));
      }
    }
    await client.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
      migration.id,
      checksum,
    ]);
  } finally {
    await client.query(`SET statement_timeout = '${MIGRATION_STATEMENT_TIMEOUT}'`);
  }
}
