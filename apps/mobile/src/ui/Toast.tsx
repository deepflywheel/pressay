import React, { useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useThemeColor, useToast } from 'heroui-native';

import { Icon } from './Icon';
import { useApp } from '../app/AppProvider';
import { MobileNotificationScheduler } from './mobile-notification-scheduler';
import { translate, useLocale } from './i18n';

/**
 * Instant Prompt: Directly using the success variant of HeroUI `Toast`
 * Place a hook in front; the hook and title are both taken from `success-soft-foreground`, matching the color of the official success icon.
 * The hint layer of HeroUI is hosted in the root `HeroUINativeProvider`. In iOS, it is presented as a separate full window floating layer.
 * Android is placed after the portal layer. When the panel (HeroUI BottomSheet / Menu) is open, it covers it instead of hanging each panel individually.
 *
 * The successful callback occurs outside of React (clipboard Promise), thus handled by the root `ToastHost` for the publishing entry.
 * Registered at the module level `showToast`; expiration and queuing are handled by the product scheduler.
 */
const hosts: ((message: string, description?: string) => void)[] = [];

/** `description` is an explanation under the title (description slot of HeroUI Toast), and it serves the same function as the interface text dictionary key in the title. */
export function showToast(message: string, description?: string): void {
  hosts[hosts.length - 1]?.(message, description);
}

/** Starting with Android 13 (API 33), the system will prompt confirmation every time it copies itself, and this cannot be disabled in the app. In iOS and earlier versions of Android, this is not the case. */
export function systemConfirmsCopy(): boolean {
  return Platform.OS === 'android' && Number(Platform.Version) >= 33;
}

/** Unified exit after copying: If the system does not pop up a notification, we will pop up "Copied". If the system does pop up a notification, it will not be repeated (same as Typeless). */
export function confirmCopied(): void {
  if (!systemConfirmsCopy()) showToast('已复制');
}

/** Account replacement and reconstruction of hosts, cancellation of the old queue and projection synchronization. */
export function ToastHost(): React.JSX.Element {
  const { state } = useApp();
  return <ToastQueueHost key={state.ownerId ?? 'signed-out'} />;
}

export function ToastQueueHost(): null {
  const { toast } = useToast();
  const locale = useLocale();
  const iconColor = useThemeColor('success-soft-foreground');
  const presentation = useRef({ toast, locale, iconColor });
  presentation.current = { toast, locale, iconColor };
  const [scheduler] = useState(() => new MobileNotificationScheduler());

  useLayoutEffect(() => {
    let projectionSerial = 0;
    let projected: { instanceId: string; toastId: string; token: number } | null = null;
    const sync = () => {
      const current = scheduler.current();
      if (projected?.instanceId === current?.instanceId) return;
      const previous = projected;
      projected = null;
      if (previous) presentation.current.toast.hide(previous.toastId);
      if (!current) return;
      const { toast: api, locale: language, iconColor: color } = presentation.current;
      const token = ++projectionSerial;
      const toastId = api.show({
        variant: 'success',
        label: translate(language, current.content.message),
        ...(current.content.description
          ? { description: translate(language, current.content.description) }
          : {}),
        icon: <Icon color={color} name="check" size={16} />,
        duration: 'persistent',
        onHide: () => {
          // Active projection and late old component callbacks cannot skip the next item.
          if (projected?.token !== token) return;
          projected = null;
          queueMicrotask(() => scheduler.dismiss(current.instanceId));
        },
      });
      projected = { instanceId: current.instanceId, toastId, token };
    };
    const unsubscribe = scheduler.subscribe(sync);
    const show = (message: string, description?: string) => scheduler.post(message, description);
    hosts.push(show);
    scheduler.setVisible(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', (state) =>
      scheduler.setVisible(state === 'active'),
    );
    return () => {
      hosts.splice(hosts.indexOf(show), 1);
      subscription.remove();
      scheduler.clear();
      unsubscribe();
    };
  }, [scheduler]);
  return null;
}
