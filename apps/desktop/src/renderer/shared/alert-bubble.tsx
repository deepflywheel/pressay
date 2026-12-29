import { type DisplayLocale } from '@pressay/contracts';
import { alertSpec, type AlertMessage, type FloatingBarAlert } from '../../shared/alerts.js';
import { useId, type ReactNode } from 'react';
import { Button, Spinner } from '@heroui/react';
import { CheckIcon, CloseIcon, CopyIcon, InfoIcon, WarningIcon } from './icons.js';

import { formatDateTime, localeTag, type MessageKey } from '../../shared/i18n.js';
import { formatShortcutLabel } from '../../shared/shortcut-label.js';
import { bridge } from './bridge.js';
import { PressayWordmark } from './brand.js';
import { useDesktopLocalization } from './i18n.js';

function messageValues(
  locale: DisplayLocale,
  values: AlertMessage['values'],
): Record<string, string | number> {
  if (!values) return {};
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => {
      if (typeof value === 'string' || typeof value === 'number') return [name, value];
      if (value.kind === 'date-time') return [name, formatDateTime(locale, value.value)];
      if (value.kind === 'shortcut')
        return [name, formatShortcutLabel(locale, value.keys, bridge().app.getPlatform())];
      return [
        name,
        new Intl.ListFormat(localeTag(locale), {
          style: 'short',
          type: 'conjunction',
        }).format(value.items),
      ];
    }),
  );
}

/** The copy is only in natural language for the current renderer and in the current interface language. */
export function localizeAlertMessage(
  locale: DisplayLocale,
  translate: (key: MessageKey, values?: Record<string, string | number>) => string,
  message: AlertMessage,
): string {
  return translate(message.key as MessageKey, messageValues(locale, message.values));
}

/**
 * Entering and Leaving Notification: `enter` fade in, `leave` fade out
 * `still` Does nothing. The animation only applies transparency and slight displacement within the window, without changing the window geometry.
 */
export type AlertMotion = 'enter' | 'leave' | 'still';

/**
 * Bubble of Independent Notification Window: The floating surface made of the same material as the capsule does not change color with the depth of the system.
 * The background color, shadows, and semantic icons are all located in `.cmp-notice*` of overlay.css. Here, only the class names are listed.
 */
export function AlertBubble({
  alert,
  motion = 'still',
}: {
  alert: FloatingBarAlert;
  motion?: AlertMotion;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const titleId = useId();
  const descriptionId = useId();
  const level = alertSpec(alert.id).level;
  const title = localizeAlertMessage(locale, t, alert.title);
  const description = alert.description ? localizeAlertMessage(locale, t, alert.description) : null;

  const spec = alertSpec(alert.id);
  const learning = alert.id === 'dictionary.learned';
  const hold = (el: HTMLElement) => {
    if (learning && alert.actions.length)
      void bridge().alerts.hold(alert.instanceId, el.matches(':hover,:focus-within'));
  };
  const result = alert.presentation === 'result';
  const receipt =
    !result &&
    !alert.body &&
    (level === 'success' || (!description && spec.duration !== 'persistent'));
  const family = result ? 'result' : receipt ? 'receipt' : 'status';
  const busy = alert.id === 'run.speech-reconnecting' || alert.id === 'run.finishing';
  const StatusIcon =
    level === 'success'
      ? CheckIcon
      : level === 'warning' || level === 'danger'
        ? WarningIcon
        : InfoIcon;
  const dismiss = (): void => {
    void bridge().alerts.dismiss(alert.id, alert.instanceId);
  };
  const brand = (
    <span data-testid="surface-alert-mark" className="cmp-notice-brand">
      <PressayWordmark height={18} />
    </span>
  );
  const close = (
    <Button
      variant="ghost"
      size="sm"
      isIconOnly
      data-testid="surface-alert-close"
      aria-label={t('alert.close')}
      className="dark cmp-notice-close"
      onPress={dismiss}
    >
      <CloseIcon />
    </Button>
  );

  return (
    <div
      data-testid="surface-alert"
      data-alert-level={level}
      data-presentation={result ? 'result' : undefined}
      data-family={family}
      data-motion={motion}
      role="dialog"
      aria-modal={false}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      tabIndex={0}
      className="cmp-notice rounded-2xl focus-visible:outline-offset-[-2px]"
      style={{
        width: learning
          ? 'max-content'
          : result || alert.body
            ? 'var(--size-notice-width)'
            : 'var(--size-notice-status-width)',
      }}
      onMouseEnter={(e) => hold(e.currentTarget)}
      onMouseLeave={(e) => hold(e.currentTarget)}
      onFocus={(e) => hold(e.currentTarget)}
      onBlur={(e) => {
        const el = e.currentTarget;
        queueMicrotask(() => hold(el));
      }}
      onKeyDown={(event) => {
        // Only handle Esc within the current notification focus chain; the occurrence of the notification itself will not take focus.
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      {learning ? (
        <div className="flex items-center gap-4" style={{ maxWidth: 'var(--size-notice-width)' }}>
          <div className="min-w-0 wrap-anywhere">
            <div id={titleId} className="cmp-notice-title" data-no-localize>
              {title}
            </div>
            {description ? (
              <div id={descriptionId} className="text-small opacity-80" data-no-localize>
                {description}
              </div>
            ) : null}
          </div>
          {alert.actions.map((item) => (
            <Button
              key={item.action}
              variant="tertiary"
              size="sm"
              className="dark cmp-notice-primary shrink-0"
              data-testid="surface-alert-primary"
              onPress={() =>
                void bridge().alerts.runAction(item.action, alert.id, alert.instanceId)
              }
            >
              {t(item.labelKey as MessageKey)}
            </Button>
          ))}
        </div>
      ) : result ? (
        <div className="cmp-notice-result-header">
          {brand}
          <span id={titleId} className="sr-only" data-no-localize>
            {title}
          </span>
          {close}
        </div>
      ) : (
        <div className="cmp-notice-heading">
          <span
            className="cmp-notice-icon"
            data-level={busy ? 'neutral' : level}
            aria-hidden="true"
          >
            {busy ? <Spinner size="sm" color="current" /> : <StatusIcon size={20} />}
          </span>
          <div id={titleId} className="cmp-notice-title" data-no-localize>
            {title}
          </div>
          {close}
        </div>
      )}
      {!learning && description ? (
        <div id={descriptionId} className="cmp-notice-description" data-no-localize>
          {description}
        </div>
      ) : null}
      {alert.body ? (
        <div
          data-testid="surface-alert-body"
          data-user-content
          data-selectable
          className="cmp-alert-body cmp-notice-body"
          tabIndex={0}
        >
          {alert.body}
        </div>
      ) : null}
      {alert.actionError ? (
        <div
          role="status"
          data-testid="surface-alert-action-error"
          className="cmp-notice-copy-error"
          data-no-localize
        >
          {localizeAlertMessage(locale, t, alert.actionError)}
        </div>
      ) : null}
      {alert.copyFailed ? (
        <div
          role="status"
          data-testid="surface-alert-copy-error"
          className="cmp-notice-copy-error"
          data-no-localize
        >
          {t('alert.copy_failed')}
        </div>
      ) : null}
      {!learning && (alert.actions.length > 0 || (!receipt && !result)) ? (
        <div className="cmp-notice-footer">
          {result
            ? !alert.copyFailed && (
                <span className="cmp-notice-copy-hint" data-no-localize>
                  {t('alert.copy_hint')}
                </span>
              )
            : brand}
          {alert.actions.map((item) => (
            <Button
              key={item.action}
              variant="tertiary"
              size="sm"
              data-testid="surface-alert-primary"
              data-copied={alert.copied ? 'true' : undefined}
              isDisabled={alert.copied === true}
              aria-label={alert.copied ? t('action.copied') : undefined}
              onPress={() =>
                void bridge().alerts.runAction(item.action, alert.id, alert.instanceId)
              }
              className="dark cmp-notice-primary"
            >
              <span className="cmp-notice-primary-slot">
                <span
                  data-no-localize
                  data-role="label"
                  data-active={alert.copied ? 'false' : 'true'}
                  aria-hidden={alert.copied ? true : undefined}
                >
                  {item.action === 'copy-again' || item.action === 'copy-to-clipboard' ? (
                    <CopyIcon size={14} />
                  ) : null}
                  {t(item.labelKey as MessageKey)}
                </span>
                <span
                  data-role="check"
                  data-active={alert.copied ? 'true' : 'false'}
                  aria-hidden={!alert.copied}
                >
                  <CheckIcon />
                </span>
              </span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
