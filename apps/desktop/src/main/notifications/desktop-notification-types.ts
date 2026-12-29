import type { AlertAction, AlertId, AlertMessageValue } from '../../shared/alerts.js';
import type { MessageKey } from '../../shared/i18n.js';
import type { NotificationEntry } from '@pressay/notifications';

type TextValues = Record<string, AlertMessageValue>;
export interface AlertTextSpec {
  readonly key: MessageKey;
  readonly values?: TextValues;
}

export interface QuotaAcknowledgment {
  /** device.json is retained across accounts; read-only and can only be accessed by the account that received the prompt at that time. */
  readonly ownerId: string;
  readonly periodEndsAt: string;
  readonly level: 'low' | 'exhausted';
}

interface DeliveryPayload {
  readonly text: string;
  readonly historyId?: string;
}

/**
 * The payload carried by each action; `never` indicates that the action has no payload.
 *
 * Mapping from `AlertAction` instead of handwritten union: The handwritten version is different from `ALERT_ACTION_SCHEMA`
 * No type links. Adding a new action without writing binding will not cause compilation errors.
 * The only guard is a test of grep on the source code text. Now, the newly added actions will automatically enter the binding union.
 * Therefore, the `never` at the end of runAction immediately causes an error, and it is necessary to add the correct handler to compile successfully.
 */
type AlertActionPayloads = {
  readonly [A in AlertAction]: A extends 'undo-learning'
    ? { undo: () => boolean }
    : A extends 'copy-again' | 'copy-to-clipboard'
      ? DeliveryPayload
      : A extends 'view-recording'
        ? { readonly recordingId: string }
        : A extends 'delete-run'
          ? { readonly historyId: string }
          : never;
};

type AlertActionBinding = {
  readonly [A in AlertAction]: [AlertActionPayloads[A]] extends [never]
    ? { readonly action: A; readonly labelKey: MessageKey }
    : {
        readonly action: A;
        readonly labelKey: MessageKey;
        readonly payload: AlertActionPayloads[A];
      };
}[AlertAction];

export interface AlertContent {
  readonly title: AlertTextSpec;
  readonly description?: AlertTextSpec;
  /** Result card and oral delivery failure receipt; not recorded in logs or product events. */
  readonly body?: string;
  /** Notify the results of the command pattern in the `result` format. */
  readonly presentation?: 'result';
  /** The 'Copy' action on the result notification has been completed: the button is checked, and the notification will disappear after a while. */
  readonly copied?: boolean;
  readonly copyFailed?: boolean;
  readonly actionError?: AlertTextSpec;
  readonly action?: AlertActionBinding;
  /** Only with an allowance prompt; the confirmed instance must be frozen for the specified period and gear. */
  readonly quotaAcknowledgment?: QuotaAcknowledgment;
}

export type ActiveAlert = NotificationEntry<AlertId, AlertContent>;
