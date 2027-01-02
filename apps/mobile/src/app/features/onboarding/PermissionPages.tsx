import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { IS_HARMONY, KEYBOARD_PLATFORM } from '../../../native/platform';
import {
  FullAccessGuide,
  KeyboardGuide,
  MicrophoneGuide,
  NetworkGuide,
} from '../../../ui/permission-guide';
import { Button, TextLink } from '../../../ui/primitives';
import { showAlert } from '../../../ui/AlertDialog';
import { StepHeading } from '../../../ui/StepHeading';
import { translate, useLocale } from '../../../ui/i18n';

/**
 * Permission Page: The permission setup phase and the homepage without permissions share the same set of pages.
 * Each page contains a title, a brief description, a demonstration animation, and synchronous steps. There is a button at the bottom; the landing point of the button is consistent with the starting point of the animation.
 * For iOS, open "Settings → Pressay"; for Android, open the system input method settings or application information.
 */
export function PermissionPage({
  title,
  description,
  children,
  help,
  buttonLabel,
  onPress,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  /** A line of text at the bottom of the page contains a link, clicking on which opens the HeroUI dialog box. */
  help?: { label: string; title: string; body: readonly string[] };
  buttonLabel: string;
  onPress(): void | Promise<void>;
}): React.JSX.Element {
  const locale = useLocale();
  return (
    <View style={styles.page}>
      <View style={styles.body}>
        <StepHeading description={description} title={title} />
        {children}
      </View>
      <View style={styles.actions}>
        <Button label={buttonLabel} onPress={() => void onPress()} />
        {/* The bottom of the page contains a link to HeroUI Native; it opens a description dialog box, and the reading button is accessible for screen readers. */}
        {help ? (
          <TextLink
            label={help.label}
            onPress={() =>
              showAlert(
                translate(locale, help.title),
                help.body.map((paragraph) => translate(locale, paragraph)).join('\n\n'),
                [{ text: translate(locale, '确定') }],
              )
            }
            role="button"
            size="sm"
            style={styles.helpButton}
          />
        ) : null}
      </View>
    </View>
  );
}

/**
 * Network Permission Page: On the National Line iPhone, users experienced a full-screen display when Pressay turned off wireless data, and the same occurred before logging in.
 * Only one option available: proceed with the guided window to "Settings → Pressay"; the page will disappear once connectivity is established.
 */
export function NetworkPage({ onPress }: { onPress(): void | Promise<void> }): React.JSX.Element {
  return (
    <PermissionPage
      buttonLabel="继续"
      description="mobile.network.description"
      onPress={onPress}
      title="mobile.network.title"
    >
      <NetworkGuide />
    </PermissionPage>
  );
}

export function MicrophonePage({
  denied,
  onPress,
}: {
  denied: boolean;
  onPress(): void | Promise<void>;
}): React.JSX.Element {
  const ios = Platform.OS === 'ios';
  if (denied) {
    return (
      <PermissionPage
        buttonLabel="前往设置"
        description="Pressay 需要麦克风把你的声音转成文字，只在你点按语音键时使用。"
        onPress={onPress}
        title="允许麦克风访问"
      >
        <MicrophoneGuide denied />
      </PermissionPage>
    );
  }
  return (
    <PermissionPage
      buttonLabel={ios ? '继续' : '允许麦克风'}
      description={
        // HarmonyOS's prompt has only Allow / Don't allow, so there is no "while using the app" to point at.
        ios || IS_HARMONY
          ? 'Pressay 需要麦克风把你的声音转成文字，只在你点按语音键时使用。'
          : 'Pressay 需要麦克风把你的声音转成文字。为了不中断语音输入，请在系统弹窗里选择「使用应用时允许」。'
      }
      onPress={onPress}
      title="开启麦克风权限"
    >
      <MicrophoneGuide denied={false} />
    </PermissionPage>
  );
}

export function KeyboardPage({
  incomplete,
  onPress,
}: {
  incomplete: boolean;
  onPress(): void;
}): React.JSX.Element {
  if (KEYBOARD_PLATFORM === 'android') {
    return (
      <PermissionPage
        buttonLabel="启用 Pressay 键盘"
        // Copy is looked up by its source text, so it must stay literal. HarmonyOS Settings has no
        // direct link to the input method page and can only open the Settings home, so the path is
        // spelled out. In basic mode the system denies the input method network access, and voice
        // input needs full experience mode.
        description={
          IS_HARMONY
            ? incomplete
              ? '还没有启用 Pressay。请在设置 → 系统 → 输入法里打开 Pressay，并选择「完整体验模式」。'
              : '在设置 → 系统 → 输入法里打开 Pressay，并选择「完整体验模式」：语音输入需要联网。'
            : incomplete
              ? '需要在系统设置里启用 Pressay，才能在任何 App 里使用。这是所有 Android 键盘都要经过的标准步骤。'
              : '启用 Pressay，并在系统警告里点「确定」。这是所有 Android 键盘都要经过的标准步骤。'
        }
        help={{
          label: 'mobile.permission.context.title',
          title: 'mobile.permission.context.title',
          body: ['mobile.permission.context.body'],
        }}
        onPress={onPress}
        title={incomplete ? '设置未完成' : '设置 Pressay 键盘'}
      >
        <KeyboardGuide />
      </PermissionPage>
    );
  }
  return (
    <PermissionPage
      buttonLabel="添加 Pressay 键盘"
      description="添加 Pressay 键盘，在任何 App 里一点即用。"
      help={{
        label: '在设置里找不到「键盘」？',
        title: '在设置里找不到「键盘」？',
        body: ['mobile.permission.keyboard_missing.body'],
      }}
      onPress={onPress}
      title="设置 Pressay 键盘"
    >
      <KeyboardGuide />
    </PermissionPage>
  );
}

export function FullAccessPage({ onPress }: { onPress(): void }): React.JSX.Element {
  return (
    <PermissionPage
      buttonLabel="允许完全访问"
      description="mobile.permission.full_access.description"
      help={{
        label: '为什么需要完全访问？',
        title: '为什么需要完全访问？',
        body: ['mobile.permission.context.body', 'mobile.permission.context.ios'],
      }}
      onPress={onPress}
      title="允许完全访问"
    >
      <FullAccessGuide />
    </PermissionPage>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, gap: 24 },
  body: { flexGrow: 1, gap: 28 },
  actions: { gap: 10 },
  helpButton: { alignSelf: 'center', minHeight: 34 },
});
