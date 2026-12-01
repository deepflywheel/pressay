/**
 * Pending shrinkage registration, reconcile each item separately.
 *
 * In the extension phase migration, if there are old structures that will be deleted or renamed in the future, register this change in the same modification:
 * `safeAfter` The previous version no longer supports reading or writing this structure, and the shrink migration only allows execution when `deadline` has not yet been shrunk, resulting in a door access failure.
 * Registration is additive only: Any shrinkage migration that references the registration key in the format of `contract` is considered completed, and the registration item is retained as historical data.
 */
export interface PendingContraction {
  /** Stable registration key, `contract` field references it for contraction migration. */
  readonly key: string;
  /** Old structures that will be deleted or renamed, such as `speech_file_tasks.request_digest`. */
  readonly removes: string;
  /** Introduce a new structure, making the old structure scalable through extended migration id. */
  readonly expand: string;
  /** Starting from this Pressay version, the code within the online and rollback windows will no longer read from or write to the old structure. */
  readonly safeAfter: string;
  /** Deadline: If the version does not shrink by the deadline, the access control fails. */
  readonly deadline: string;
}

export const PENDING_CONTRACTIONS: readonly PendingContraction[] = [
  {
    key: 'retired-quota-overrides',
    removes: 'quota_overrides',
    expand: '0083_retire_quota_overrides',
    safeAfter: '1.4.0',
    deadline: '1.5.0',
  },
  {
    key: 'retired-billing-commands',
    removes: 'billing_commands, billing_subscriptions.{scheduled_command_id,processing_command_id}',
    expand: '0093_billing_account_deletion',
    safeAfter: '1.4.0',
    deadline: '1.5.0',
  },
  {
    key: 'billing-transaction-table-names',
    removes:
      'billing_payments, billing_store_purchases, billing_{grants,refunds,disputes,tax_entries}.payment_id',
    expand: '0096_billing_transactions',
    safeAfter: '1.4.0',
    deadline: '1.5.0',
  },
  // Voice commands are now executed after transcription via HTTP. Segmented sessions no longer require reclamation of commands; columns are reserved for the contraction phase before deletion.
  {
    key: 'retired-segmented-command-claim',
    removes: 'segmented_speech_runs.command_started_at',
    expand: '0103_segmented_speech_runs',
    safeAfter: '1.4.0',
    deadline: '1.5.0',
  },
];
