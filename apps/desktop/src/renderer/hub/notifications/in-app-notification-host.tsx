import { Toast, ToastQueue } from '@heroui/react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { useDesktopLocalization } from '../../shared/i18n.js';
import { localizeAlertMessage } from '../../shared/alert-bubble.js';
import { bridge } from '../../shared/bridge.js';
import {
  InAppNotificationScheduler,
  type InAppNotification,
} from './in-app-notification-scheduler.js';

/** HeroUI queue only projects the winner, does not receive pending items, and does not set a timeout. */
export class InAppToastProjection {
  readonly queue = new ToastQueue<InAppNotification>({ maxVisibleToasts: 1, exitDuration: 0 });
  private instanceId: string | null = null;
  private detaching = false;
  private stop: (() => void) | null = null;

  constructor(private readonly scheduler: InAppNotificationScheduler) {}

  attach(): () => void {
    const sync = (): void => {
      const current = this.scheduler.current();
      if (this.instanceId === current?.instanceId) return;
      this.detaching = true;
      this.queue.clear();
      this.detaching = false;
      this.instanceId = current?.instanceId ?? null;
      if (current)
        this.queue.add(current, {
          timeout: 0,
          onClose: () => {
            if (!this.detaching) queueMicrotask(() => this.scheduler.dismiss(current.instanceId));
          },
        });
    };
    this.stop = this.scheduler.subscribe(sync);
    sync();
    return () => {
      this.stop?.();
      this.stop = null;
      this.detaching = true;
      this.queue.clear();
      this.detaching = false;
      this.instanceId = null;
    };
  }
}

export function InAppNotificationHost({ scheduler }: { scheduler: InAppNotificationScheduler }) {
  const { locale, t } = useDesktopLocalization();
  const projection = useMemo(() => new InAppToastProjection(scheduler), [scheduler]);
  useEffect(() => projection.attach(), [projection]);
  useEffect(() => {
    const sync = (): void => scheduler.setVisible(document.visibilityState === 'visible');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      scheduler.setVisible(false);
    };
  }, [scheduler]);

  return (
    <Toast.Provider
      queue={projection.queue}
      maxVisibleToasts={1}
      placement="bottom end"
      hotkey={[]}
      width="max-content"
      className="w-max! min-w-0! max-w-[calc(100vw-2rem)]"
    >
      {({ toast }) => {
        const content = toast.content.content;
        const compactSuccess = content.level === 'success' && !content.description;
        return (
          <Toast
            toast={toast}
            className="relative! w-max max-w-[min(460px,calc(100vw-2rem))]"
            variant={
              content.level === 'neutral' || content.level === 'success' ? 'default' : content.level
            }
          >
            <Toast.Indicator
              variant={content.level === 'neutral' ? 'default' : content.level}
              className={content.level === 'success' ? 'text-success-soft-foreground' : undefined}
            />
            <Toast.Content className="min-w-0">
              <Toast.Title>{localizeAlertMessage(locale, t, content.title)}</Toast.Title>
              {content.description ? (
                <Toast.Description>
                  {localizeAlertMessage(locale, t, content.description)}
                </Toast.Description>
              ) : null}
            </Toast.Content>
            {compactSuccess ? null : <Toast.CloseButton />}
          </Toast>
        );
      }}
    </Toast.Provider>
  );
}

const InAppNotificationsContext = createContext<InAppNotificationScheduler | null>(null);

export function useInAppNotifications(): InAppNotificationScheduler {
  const scheduler = useContext(InAppNotificationsContext);
  if (!scheduler) throw new Error('应用内通知必须在 HubNotificationProvider 中发布。');
  return scheduler;
}

/** Each Hub document is held separately; account changes are cleared, and existing page feedback has not yet been posted to this queue. */
export function HubNotificationProvider({ children }: { children: ReactNode }) {
  const [scheduler] = useState(() => new InAppNotificationScheduler());
  useEffect(() => bridge().auth.onStateChanged(() => scheduler.clear()), [scheduler]);
  return (
    <InAppNotificationsContext.Provider value={scheduler}>
      {children}
      <InAppNotificationHost scheduler={scheduler} />
    </InAppNotificationsContext.Provider>
  );
}
