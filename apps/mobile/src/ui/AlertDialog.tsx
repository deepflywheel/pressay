import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Dialog, useThemeColor } from 'heroui-native';

import { Icon, type IconName } from './Icon';
import { translate, useLocale } from './i18n';
import { Button } from './primitives';

/** Buttons identical to system `Alert.alert`: `cancel` is for hiding, `destructive` is a destructive action. */
export interface AlertButton {
  text: string;
  style?: 'default' | 'cancel' | 'destructive';
  onPress?: () => void;
}

/**
 * Optional status icons for dialog boxes: Forms and confirmation types use `accent` soft background, destructive confirmation uses `danger` soft background, and the icons use the same color as the soft background foreground.
 * (color「Emphasize blue」, components「Dialog Box」）。
 */
export interface AlertOptions {
  icon?: IconName;
}

interface AlertRequest {
  title: string;
  message?: string;
  buttons?: readonly AlertButton[];
  options?: AlertOptions;
}

const hosts: ((request: AlertRequest) => void)[] = [];

/**
 * Confirmation and Explanation Dialog Box: HeroUI `Dialog`, the calling form is the same as the system `Alert.alert` (title, text, buttons).
 * The copy text has been formatted according to the current language at the calling point. All reconfirmations, exit confirmations, and error messages are processed here, without popping up system dialog boxes.
 *
 * Calls are mostly occurring in event callbacks (button clicks, clipboard Promises, preference writing failures), hence they are handled by the root `AlertHost`.
 * Register the presentation function at the module level for `showAlert`, following the same approach as `ui/Toast`.
 */
export function showAlert(
  title: string,
  message?: string,
  buttons?: readonly AlertButton[],
  options?: AlertOptions,
): void {
  hosts[hosts.length - 1]?.({ title, message, buttons, options });
}

/**
 * Button variants using HeroUI: destructive `danger`, cancel `tertiary`; use `tertiary` when there is only one notification button (same as the official base dialog box);
 * For buttons with destructive effects, the value is `tertiary` (not similar to the disabled `secondary`), otherwise it is `primary`.
 */
function variantOf(
  button: AlertButton,
  buttons: readonly AlertButton[],
): 'primary' | 'tertiary' | 'danger' {
  if (button.style === 'destructive') return 'danger';
  if (button.style === 'cancel' || buttons.length === 1) return 'tertiary';
  return buttons.some((other) => other.style === 'destructive') ? 'tertiary' : 'primary';
}

/**
 * In the dialog boxes, `tertiary` uses `overlay-foreground`'s `5%`: Each dialog box in the official example app is set up this way.
 * At the same level as the status icon's rounded bottom, closer to the `overlay` surface than the default `default` bottom.
 */
const DIALOG_TERTIARY = 'bg-overlay-foreground/5';

/**
 * The only dialog box host hanging at the root of the app, within `HeroUINativeProvider`. Both combinations follow the official example app of HeroUI Native.
 *:
 * Confirm (two or more buttons) for deletion confirmation: Optional 40-circle status icon, title, description, and `md` button in vertical column.
 *   Active actions or destructive actions are at the top, with "Cancel" at the bottom. You can only leave by clicking the button; clicking the mask or scrolling down does not work. The Android back button is equivalent to clicking "Cancel".
 * Notification (with only one button) with basic dialog box: `Dialog.Close` in the upper right corner, the only button is located to the right, without any other bars;
 *   The point mask, slide down, and close buttons all serve the same purpose of hiding the point button.
 */
export function AlertHost(): React.JSX.Element {
  const locale = useLocale();
  const [accentSoftForeground, dangerSoftForeground] = useThemeColor([
    'accent-soft-foreground',
    'danger-soft-foreground',
  ]);
  const [request, setRequest] = useState<AlertRequest | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const show = (next: AlertRequest) => {
      setRequest(next);
      setOpen(true);
    };
    hosts.push(show);
    return () => {
      hosts.splice(hosts.indexOf(show), 1);
    };
  }, []);

  const buttons = useMemo<readonly AlertButton[]>(
    () => (request?.buttons?.length ? request.buttons : [{ text: translate(locale, '确定') }]),
    [locale, request],
  );
  const notice = buttons.length === 1 && buttons[0]!.style !== 'destructive';
  const cancel = notice ? buttons[0] : buttons.find((button) => button.style === 'cancel');
  const ordered =
    cancel && !notice ? [...buttons.filter((button) => button !== cancel), cancel] : buttons;
  const destructive = buttons.some((button) => button.style === 'destructive');
  const icon = request?.options?.icon;

  const choose = (button: AlertButton | undefined) => {
    setOpen(false);
    button?.onPress?.();
  };

  return (
    <Dialog
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) choose(cancel);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay isCloseOnPress={notice} />
        <Dialog.Content isSwipeable={notice}>
          {notice ? (
            <Dialog.Close
              accessibilityLabel={translate(locale, '关闭')}
              className="absolute top-3 right-2.5 z-50"
              variant="ghost"
            />
          ) : null}
          {icon ? (
            <View
              className={destructive ? 'bg-danger-soft' : 'bg-accent-soft'}
              style={[styles.status, notice && styles.statusNotice]}
            >
              <Icon
                color={destructive ? dangerSoftForeground : accentSoftForeground}
                name={icon}
                size={16}
              />
            </View>
          ) : null}
          <View
            style={[
              styles.heading,
              notice && styles.headingNotice,
              notice && !icon && styles.headingBesideClose,
            ]}
          >
            <Dialog.Title>{request?.title ?? ''}</Dialog.Title>
            {request?.message ? <Dialog.Description>{request.message}</Dialog.Description> : null}
          </View>
          <View style={notice ? styles.noticeActions : styles.actions}>
            {ordered.map((button) => {
              const variant = variantOf(button, buttons);
              return (
                <Button
                  key={button.text}
                  className={variant === 'tertiary' ? DIALOG_TERTIARY : undefined}
                  label={button.text}
                  onPress={() => choose(button)}
                  variant={variant}
                />
              );
            })}
          </View>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}

const styles = StyleSheet.create({
  status: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  // The status icon of the basic dialog box is `size-9`, and the title is `gap-1.5` away from the description.
  statusNotice: { width: 36, height: 36, borderRadius: 18 },
  heading: { gap: 4, marginBottom: 32 },
  headingNotice: { gap: 6 },
  // When there is no status icon, the title is on the same line as the close button in the top-right corner, with the close button on the right side leaving a space.
  headingBesideClose: { paddingRight: 28 },
  actions: { gap: 12 },
  noticeActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12 },
});
