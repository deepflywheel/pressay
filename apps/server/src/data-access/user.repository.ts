import { randomUUID } from 'node:crypto';

import {
  DEFAULT_MY_PREFERENCES,
  MY_PREFERENCES_SCHEMA,
  type AuthUser,
  type InstalledClientPlatform,
  type MyPreferences,
  type UpdateMyPreferencesBody,
} from '@pressay/contracts';

import { accountPublicKey } from './context-key.repository.js';
import type { PoolClient } from 'pg';

import { getPool, withTransaction } from '../platform/db/database.js';

interface UserRow {
  avatar_version: string | null;
  id: string;
  email: string;
  display_name: string | null;
  plan: string;
  locale: string | null;
  preferred_speech_provider: string;
  punctuation_style: unknown;
  spoken_languages: unknown;
  output_language: string;
  translation_languages: unknown;
  last_translation_language: string | null;
  history_retention: string;
  onboarding_completed: boolean;
  onboarding_completed_macos: boolean;
  onboarding_completed_windows: boolean;
  onboarding_completed_ios: boolean;
  onboarding_completed_android: boolean;
  created_at: Date;
}

/** The subscription feature is an internal server fact; it is only represented on the wire as entitlement.source. */
export type UserPlan = 'free' | 'pro';

/**
 * The complete account view within the server. The wire contract delivers it in three parts:
 * Identity uses AUTH_USER, preferences use MY_PREFERENCES, and business facts use entitlement.
 */
export interface UserAccount {
  readonly avatarVersion?: string | null;
  readonly id: string;
  readonly email: string;
  readonly plan: UserPlan;
  /** `onboardingCompleted` Here it refers to the account-level compatibility value; on wire, it is rewritten by `toMyPreferences` according to the requested platform. */
  readonly preferences: MyPreferences;
  /** Whether the guidance is completed, categorized by platform. */
  readonly onboardingByPlatform: Readonly<Record<InstalledClientPlatform, boolean>>;
  readonly createdAt: string;
}

/** Platform → List Name; the platform is derived from a closed enumeration, and the list name does not come from the request. */
const ONBOARDING_COLUMNS: { readonly [P in InstalledClientPlatform]: string } = {
  macos: 'onboarding_completed_macos',
  windows: 'onboarding_completed_windows',
  ios: 'onboarding_completed_ios',
  android: 'onboarding_completed_android',
};

/**
 * Field normalization: If a column value is invalid, only that field will be reset to the default, without affecting other fields.
 * If the entire `safeParse` fails, it will default to the overall failure, and the message "(`spoken_languages` has a dirty value)" will be emphasized.
 * "locale, retention period, and boot state have all been reset" — especially the reset of the retention period to the default means that the history is truly deleted.
 * The local cache side (`local/files.ts`'s `CACHED_PREFERENCES_SCHEMA`) is actually processed field by field (`.catch`).
 * There is no reason for the server to be more crude.
 */
function toPreferences(raw: Record<keyof MyPreferences, unknown>): MyPreferences {
  const shape = MY_PREFERENCES_SCHEMA.shape;
  const entries = Object.keys(shape).map((key) => {
    const field = key as keyof MyPreferences;
    const parsed = shape[field].safeParse(raw[field]);
    return [field, parsed.success ? parsed.data : DEFAULT_MY_PREFERENCES[field]] as const;
  });
  return Object.fromEntries(entries) as MyPreferences;
}

function toUserAccount(row: UserRow): UserAccount {
  return {
    id: row.id,
    avatarVersion: row.avatar_version,
    email: row.email,
    plan: row.plan as UserPlan,
    preferences: toPreferences({
      displayName: row.display_name,
      locale: row.locale,
      speechProvider: row.preferred_speech_provider,
      punctuationStyle: row.punctuation_style,
      spokenLanguages: row.spoken_languages,
      outputLanguage: row.output_language,
      translationLanguages: row.translation_languages,
      lastTranslationLanguage: row.last_translation_language,
      historyRetention: row.history_retention,
      onboardingCompleted: row.onboarding_completed,
    }),
    onboardingByPlatform: {
      macos: row.onboarding_completed_macos === true,
      windows: row.onboarding_completed_windows === true,
      ios: row.onboarding_completed_ios === true,
      android: row.onboarding_completed_android === true,
    },
    createdAt: row.created_at.toISOString(),
  };
}

export function toAuthUser(account: UserAccount): AuthUser {
  return {
    id: account.id,
    avatarVersion: account.avatarVersion ?? null,
    email: account.email,
    createdAt: account.createdAt,
  };
}

/**
 * Preferences on the wire indicate: `onboardingCompleted` takes the platform of the requesting party; if no platform is reported, a account-level compatibility value is used.
 */
export function toMyPreferences(
  account: UserAccount,
  platform: InstalledClientPlatform | null,
): MyPreferences {
  if (platform === null) return account.preferences;
  return { ...account.preferences, onboardingCompleted: account.onboardingByPlatform[platform] };
}

const USER_COLUMNS = [
  'u.id',
  'u.email',
  'u.plan',
  'u.created_at',
  'u.avatar_version',
  'p.display_name',
  'p.locale',
  'p.preferred_speech_provider',
  'p.punctuation_style',
  'p.spoken_languages',
  'p.output_language',
  'p.translation_languages',
  'p.last_translation_language',
  'p.history_retention',
  'p.onboarding_completed',
  ...Object.values(ONBOARDING_COLUMNS).map((column) => `p.${column}`),
].join(', ');

/** Preference field → Column name; PATCH only updates the fields that appear. `onboardingCompleted` Categorized by platform, handled separately. */
const PREFERENCE_COLUMNS: {
  readonly [K in Exclude<keyof MyPreferences, 'onboardingCompleted'>]: string;
} = {
  displayName: 'display_name',
  locale: 'locale',
  speechProvider: 'preferred_speech_provider',
  punctuationStyle: 'punctuation_style',
  spokenLanguages: 'spoken_languages',
  outputLanguage: 'output_language',
  translationLanguages: 'translation_languages',
  lastTranslationLanguage: 'last_translation_language',
  historyRetention: 'history_retention',
};
const JSONB_PREFERENCES = new Set<keyof typeof PREFERENCE_COLUMNS>([
  'spokenLanguages',
  'translationLanguages',
]);

export class TranslationSelectionConflict extends Error {}

export const userRepository = {
  async findByEmail(email: string, client?: PoolClient): Promise<UserAccount | null> {
    const result = await (client ?? getPool()).query<UserRow>(
      `SELECT ${USER_COLUMNS}
       FROM users u JOIN user_preferences p ON p.user_id = u.id
       WHERE u.email = $1`,
      [email.toLowerCase()],
    );
    const row = result.rows[0];
    return row ? toUserAccount(row) : null;
  },

  async findById(id: string, client?: PoolClient): Promise<UserAccount | null> {
    const result = await (client ?? getPool()).query<UserRow>(
      `SELECT ${USER_COLUMNS}
       FROM users u JOIN user_preferences p ON p.user_id = u.id
       WHERE u.id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row ? toUserAccount(row) : null;
  },

  /**
   * Register by logging in with a specific email for the first time. There is no separate registration process in the product; the verification code serves as the registration mechanism.
   * When a transaction client is passed in, the file creation and session writing are performed within the same transaction. If the session writing fails, the account will not be stored in the database.
   * Prefer to set DEFAULT_MY_PREFERENCES for all; the interface language is not stored based on the email language, and is only written after explicit selection by the client.
   */
  async findOrCreateByEmail(email: string, client?: PoolClient): Promise<UserAccount> {
    const normalized = email.toLowerCase();
    if (!client) {
      return withTransaction((transaction) => this.findOrCreateByEmail(normalized, transaction));
    }
    const existing = await this.findByEmail(normalized, client);
    if (existing) return existing;

    const now = new Date();
    // The account root and preference lines are created together for transactions; the initial login is absorbed by the unique constraint of the email, and then the account ID is claimed based on the email.
    await client.query(
      `INSERT INTO users (id, email, plan, created_at)
       VALUES ($1, $2, 'free', $3)
       ON CONFLICT (email) DO NOTHING`,
      [randomUUID(), normalized, now],
    );
    const owner = await client.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [
      normalized,
    ]);
    const userId = owner.rows[0]?.id;
    if (!userId) throw new Error('用户创建后立即读取失败');
    await client.query(
      `INSERT INTO user_preferences (user_id, updated_at)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, now],
    );

    await accountPublicKey(userId, client);
    const created = await this.findByEmail(normalized, client);
    if (!created) throw new Error('用户创建后立即读取失败');
    return created;
  },

  async update(
    id: string,
    changes: UpdateMyPreferencesBody,
    platform: InstalledClientPlatform | null,
    transaction?: PoolClient,
  ): Promise<UserAccount> {
    if (!transaction)
      return withTransaction((client) => this.update(id, changes, platform, client));
    if (
      changes.translationLanguages !== undefined ||
      changes.lastTranslationLanguage !== undefined
    ) {
      // List, selection, and rollback are completed within the same line lock, and cannot be verified using the old account snapshot during authentication.
      const locked = await transaction.query<UserRow>(
        'SELECT translation_languages, last_translation_language FROM user_preferences WHERE user_id = $1 FOR UPDATE',
        [id],
      );
      const row = locked.rows[0];
      if (!row) throw new Error('账户偏好不存在');
      const languages =
        changes.translationLanguages ??
        MY_PREFERENCES_SCHEMA.shape.translationLanguages.parse(row.translation_languages);
      const requested = changes.lastTranslationLanguage;
      if (requested != null && !languages.includes(requested)) {
        throw new TranslationSelectionConflict('翻译目标已移除，请刷新后重新选择');
      }
      const previous = requested === undefined ? row.last_translation_language : requested;
      changes = {
        ...changes,
        lastTranslationLanguage:
          previous && languages.includes(previous) ? previous : (languages[0] ?? null),
      };
    }
    const assignments: string[] = [];
    const values: unknown[] = [];

    for (const key of Object.keys(PREFERENCE_COLUMNS) as (keyof typeof PREFERENCE_COLUMNS)[]) {
      if (!(key in changes)) continue;
      const value = changes[key];
      values.push(
        JSONB_PREFERENCES.has(key) && value !== null ? JSON.stringify(value) : (value ?? null),
      );
      assignments.push(`${PREFERENCE_COLUMNS[key]} = $${values.length}`);
    }

    if (changes.onboardingCompleted !== undefined) {
      values.push(changes.onboardingCompleted);
      const value = `$${values.length}`;
      if (platform === null) {
        // No platform reported, only account-level compatibility values written (me [preferences.onboarding-unidentified-account-level]).
        assignments.push(`onboarding_completed = ${value}`);
      } else {
        // Write in one of the grids on this platform, allowing for synchronization of four grids; the values read from the right side of SET are the old values of the other three grids. This statement only modifies this one grid.
        const others = (Object.keys(ONBOARDING_COLUMNS) as InstalledClientPlatform[])
          .filter((candidate) => candidate !== platform)
          .map((candidate) => ONBOARDING_COLUMNS[candidate]);
        assignments.push(`${ONBOARDING_COLUMNS[platform]} = ${value}`);
        assignments.push(
          `onboarding_completed = (${[`${value}::boolean`, ...others].join(' OR ')})`,
        );
      }
    }

    if (assignments.length > 0) {
      values.push(new Date());
      assignments.push(`updated_at = $${values.length}`);
      values.push(id);
      await transaction.query(
        `UPDATE user_preferences SET ${assignments.join(', ')} WHERE user_id = $${values.length}`,
        values,
      );
    }

    const updated = await this.findById(id, transaction);
    if (!updated) throw new Error(`用户 ${id} 不存在`);
    return updated;
  },

  /**
   * Finally, the deletion transaction will clean up all product data and terminate the financial-related activities. The intention to verify the payment account has been persisted in the preceding transactions.
   * No financial account can share the caller transaction with verification code consumption; if any step fails, the entire process will be rolled back.
   */
  /** Share the User row lock with the first purchaser to ensure that the deletion of a financial account cannot conflict with account creation. */
  async lockAccountDeletion(
    id: string,
    client: PoolClient,
  ): Promise<{ exists: boolean; hasBillingAccount: boolean }> {
    const user = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [id]);
    const billing = await client.query('SELECT id FROM billing_accounts WHERE user_id = $1', [id]);
    return { exists: user.rows.length > 0, hasBillingAccount: billing.rows.length > 0 };
  },

  async deleteAccount(id: string, transaction?: PoolClient): Promise<void> {
    if (!transaction) {
      await withTransaction((client) => this.deleteAccount(id, client));
      return;
    }
    const client = transaction;
    // The billing request may resume in a new transaction. Wait for pending
    // child inserts before collecting recording keys and session receipts.
    const account = await client.query<{ email: string }>(
      'SELECT email FROM users WHERE id=$1 FOR UPDATE',
      [id],
    );
    const user = account.rows[0];
    if (!user) return;
    // user_preferences、sessions、usage_records、cost_records、command_requests、
    // dictionary_entries and client_events are deleted cascadally at the foreign key level; with the email as the key
    // The OTP must be explicitly cleared to ensure that "deleting the account" overwrites the product data with the same email.
    await client.query('DELETE FROM email_otp_challenges WHERE email = $1', [user.email]);
    // Audit facts need to be retained, but the email addresses of deleted accounts are no longer necessary to retain; both sides of the role have been anonymized.
    // Match both id and email: target columns can be empty (no account targets for provider-level operations).
    // Rows that only record email addresses instead of IDs are not allowed to leave plaintext addresses after deletion.
    await client.query(
      `UPDATE admin_audit_logs SET target_email = 'deleted@pressay.invalid'
       WHERE target_user_id = $1 OR target_email = $2`,
      [id, user.email],
    );
    await client.query(
      `UPDATE admin_audit_logs SET actor_email = 'deleted@pressay.invalid'
       WHERE actor_user_id = $1 OR actor_email = $2`,
      [id, user.email],
    );
    await client.query(
      'DELETE FROM oauth_flows WHERE email = $1 OR subject IN (SELECT subject FROM auth_identities WHERE user_id = $2)',
      [user.email, id],
    );
    await client.query(
      "UPDATE speech_file_tasks SET status='abandoned',next_poll_at=now() WHERE user_id=$1",
      [id],
    );
    // Feedback rows are deleted cascadally with foreign keys; recordings are stored in object storage, and registration and deletion must be performed first to prevent leaving unclaimed objects.
    await client.query(
      `INSERT INTO feedback_audio_purges (object_key, created_at)
       SELECT 'feedback/' || id::text || '.ogg', now() FROM feedback WHERE user_id = $1 AND audio_state <> 'none'
       ON CONFLICT (object_key) DO NOTHING`,
      [id],
    );
    await client.query(
      'UPDATE billing_accounts SET user_id = NULL, detached_at = now(), updated_at = now() WHERE user_id = $1',
      [id],
    );
    // Only the digest of a session destroyed by this transaction can confirm deletion.
    await client.query(
      `INSERT INTO account_deletion_receipts (token_hash)
       SELECT token_hash FROM sessions WHERE user_id=$1 AND admin_scope=false
       ON CONFLICT DO NOTHING`,
      [id],
    );
    await client.query('DELETE FROM users WHERE id = $1', [id]);
  },
};
