import { formatList } from '../../ui/list-format.localized';
import { TranslationLanguagesEditor } from '../../ui/TranslationLanguagesEditor';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Image,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type TextInput,
} from 'react-native';
import { Alert as Notice, Input, TextArea } from 'heroui-native';
import {
  MAX_SPOKEN_LANGUAGES,
  TRANSCRIPTION_LANGUAGES,
  resolveSpokenLanguages,
} from '@pressay/contracts';

import { useApp } from '../AppProvider';
// The App title icon at the top of the practice section uses the same material as the website (identical byte by byte, see tests/ui/onboarding.test.ts).
import gmailIcon from '../../assets/app-icons/gmail.webp';
import whatsappIcon from '../../assets/app-icons/whatsapp.webp';
// The illustration in the description shows the voice key on the keyboard: the same microphone as the keyboard capsule.
import keyboardMic from '../../keyboard/icons/mic.png';
import keyboardWrite from '../../keyboard/icons/write.png';
import { KEYBOARD_CATALOG, isTypingKeyboard } from '../../domain/keyboard-catalog';
import {
  advanceOnboarding,
  ONBOARDING_FIRST_STEP,
  ONBOARDING_STEP_COUNT as STEP_COUNT,
  ONBOARDING_STEPS,
  onboardingGatePassed,
  onboardingMissingGate,
  onboardingProgressFor,
  onboardingSpokenLanguages,
  onboardingStepConfirmed,
  onboardingTypingKeyboards,
  onboardingVisibleSteps,
  recommendedTypingKeyboards,
  typingKeyboardChanges,
  type OnboardingPermissionInfo,
  type OnboardingPlatform,
} from '../../domain/onboarding';
import { selectPreferences } from '../../domain/mobile-state';
import {
  onboardingTranslationLanguages,
  translationLanguagesPatch,
} from '../../domain/translation-languages';
import { systemLocaleTag } from '../../domain/mobile-store';
import { mobileRuntime, type KeyboardPracticeMode } from '../../native/mobile-runtime';
import { IS_HARMONY } from '../../native/platform';
import { devlog } from '../../services/devlog';
import { FullAccessPage, KeyboardPage, MicrophonePage, PermissionPage } from './PermissionPages';
import {
  BrandMark,
  Button,
  Card,
  CheckList,
  Field,
  Heading,
  Pill,
  Progress,
  Screen,
  Sheet,
  TextLink,
} from '../../ui/primitives';
import { KeyboardAddSheet } from '../../ui/KeyboardAddSheet';
import { SoundBars } from '../../ui/SoundBars';
import { Row } from '../../ui/primitives';
import { Icon } from '../../ui/Icon';
import { StepHeading } from '../../ui/StepHeading';
import { useOpenSettingsWithGuide } from '../../ui/permission-guide/open-settings';
import { GlobeMenuArt } from '../../ui/GlobeMenuArt';
import { SwitchKeyboardArt } from '../../ui/SwitchKeyboardArt';
import { useTheme, type Theme } from '../../ui/theme';
import { Text, translate, useLocale } from '../../ui/i18n';
import { localizedLanguageName } from '../../ui/language-display';

/**
 * Each page of the practice section focuses on a specific exercise, and the current keyboard is displayed, similar to Typeless.
 * `ONBOARDING_ENABLE_KEYBOARD_STEPS` Synonym: Move between these two steps without using the keyboard; retract when leaving.
 */
const KEYBOARD_PRACTICE_STEPS: ReadonlySet<number> = new Set([
  ONBOARDING_STEPS.practice,
  ONBOARDING_STEPS.translationPractice,
  ONBOARDING_STEPS.commandPractice,
]);

export function OnboardingScreen(): React.JSX.Element {
  const { state, dispatch, updatePreferences } = useApp();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  // HarmonyOS follows the Android input method shape ('harmony' is not 'ios').
  const platform: OnboardingPlatform = Platform.OS === 'ios' ? 'ios' : 'android';
  // The boot progress indicates device actions (such as enabling the keyboard). The status "Boot completed" is recorded on the account for the same platform across devices, and it is only recorded once per platform.
  // Progress is the **furthest step reached**, which neither increases nor decreases: it encompasses both "where the cold start has been" and "which steps have been confirmed".
  // No return from the guide: The browsing position is fixed to this page only when the result is obtained, otherwise it moves forward with the progress.
  // Progress attribution to the original account: Accounts left behind (including re-establishing the email after deletion) will not be used; starting from scratch.
  const progress = onboardingProgressFor(state.device, state.ownerId);
  const writeProgress = (onboardingStep: number) =>
    dispatch({ type: 'patch-device', patch: { onboardingStep, onboardingOwnerId: state.ownerId } });
  const [cursor, setCursor] = useState<number | null>(null);
  // Serial number 0 is a reserved space left by the agreement page, not included in the guidance: The progress is still halted on the device above it, starting from the first step.
  const step = Math.min(Math.max(cursor ?? progress, ONBOARDING_FIRST_STEP), STEP_COUNT - 1);
  const [permissions, setPermissions] = useState<OnboardingPermissionInfo>({
    loaded: false,
    microphone: 'not-determined',
    keyboardEnabled: false,
    keyboardSelected: false,
    keyboardFullAccess: false,
    keyboardLastSeenAt: 0,
  });
  const [microphoneRequestAttempted, setMicrophoneRequestAttempted] = useState(false);
  const [keyboardSetupAttempted, setKeyboardSetupAttempted] = useState(false);
  const openSettingsWithGuide = useOpenSettingsWithGuide();

  const refreshPermissions = async () => {
    try {
      const info = await mobileRuntime.getPlatformInfo();
      const next: OnboardingPermissionInfo = {
        loaded: true,
        microphone: info.microphone,
        keyboardEnabled: info.keyboardEnabled,
        keyboardSelected: info.keyboardSelected,
        keyboardFullAccess: info.keyboardFullAccess,
        keyboardLastSeenAt: info.keyboardLastSeenAt,
      };
      // Practice page is also being polled: No change means no re-rendering, to avoid disturbing the practice box with every update.
      setPermissions((current) =>
        (Object.keys(next) as (keyof OnboardingPermissionInfo)[]).every(
          (key) => current[key] === next[key],
        )
          ? current
          : next,
      );
    } catch {
      // The native status is unavailable, so the current permission page remains paused. Verification will be performed again during the actual recording.
    }
  };

  useEffect(() => {
    void refreshPermissions();
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      void refreshPermissions();
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const switching = step === ONBOARDING_STEPS.switchKeyboard;
    // Android Practice Page: To determine whether the current input method is Pressay: The system selector does not switch between foreground and background modes; it can only be polled.
    if (!switching && !(platform === 'android' && KEYBOARD_PRACTICE_STEPS.has(step))) return;
    const timer = setInterval(() => void refreshPermissions(), 700);
    return () => clearInterval(timer);
  }, [step]);

  const moveTo = (target: number) => {
    if (!KEYBOARD_PRACTICE_STEPS.has(target)) Keyboard.dismiss();
    setCursor(target);
  };
  // `skip` is skipped along with the next step: It's impossible to practice translation exercises without selecting the target language for translation.
  const next = (skip = 0) => {
    writeProgress(advanceOnboarding(progress, step + skip));
    moveTo(Math.min(step + 1 + skip, STEP_COUNT - 1));
    if (step === STEP_COUNT - 1)
      void updatePreferences({ onboardingCompleted: true }).catch(() => undefined);
  };
  // If the actual result is obtained, this step is considered completed (onboarding「Practice」，aligned with Typeless mobile devices）：
  // Progress should be written on the spot, without waiting for the next point; the browsing position should be fixed on this page first. Otherwise, as the progress increases, the page will automatically jump to the next step.
  const completeStep = () => {
    setCursor(step);
    if (onboardingStepConfirmed(progress, step)) return;
    writeProgress(advanceOnboarding(progress, step));
  };

  // After passing the permission page, the permission is still missing: first display the missing page, then complete it to return to the original position.
  const missingGate = onboardingMissingGate(step, permissions);
  const shown = missingGate ?? step;
  const visibleSteps = onboardingVisibleSteps(platform);
  const position = Math.max(0, visibleSteps.indexOf(shown));
  const progressValue = (position + 1) / visibleSteps.length;
  // When the current input method is not Pressay, switch to another page and return to the practice mode automatically, same as with Typeless).
  // There is no fixed step to switch between options in iOS; this is the only place where a switch page appears in iOS.
  const currentKeyboard = useCurrentKeyboard(KEYBOARD_PRACTICE_STEPS.has(shown));
  const interrupted = KEYBOARD_PRACTICE_STEPS.has(shown) && currentKeyboard === 'other';
  const practicing = KEYBOARD_PRACTICE_STEPS.has(shown) && !interrupted;

  // Permission page has the same format as Typeless: automatically proceed if met, without a "allowed" status or "continue".
  const gatePassed = onboardingGatePassed(step, permissions, platform);
  useEffect(() => {
    if (gatePassed) next();
    // next: Each rendering is a new function; it advances only when the release criterion or the step changes, and the repeated advancement is prevented by the advanceOnboarding idempotency.
  }, [gatePassed, step]);

  // Do not draw the permission page before knowing the answer: If the reading does not return or if the conditions are met and it is time to proceed, then draw it out and it will flash.
  const undecided =
    PERMISSION_GATE_STEPS.has(shown) && (!permissions.loaded || (shown === step && gatePassed));

  // Development timeline of page switching and permission reading: On the actual machine, a "snap" at a certain page can only be traced by which criterion was first violated (devlog in Debug accessing system logs).
  const page = interrupted ? 'switch-interrupted' : `step-${shown}`;
  useEffect(() => {
    devlog('info', 'onboarding.page', {
      page,
      step,
      progress,
      missingGate: missingGate ?? -1,
      currentKeyboard,
      microphone: permissions.microphone,
      keyboardEnabled: permissions.keyboardEnabled,
      keyboardFullAccess: permissions.keyboardFullAccess,
      keyboardLastSeenAt: permissions.keyboardLastSeenAt,
    });
  }, [page]);
  const pageRef = useRef(page);
  pageRef.current = page;

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () =>
      devlog('info', 'onboarding.keyboard', { event: 'show', page: pageRef.current }),
    );
    const hidden = Keyboard.addListener('keyboardDidHide', () =>
      devlog('info', 'onboarding.keyboard', { event: 'hide', page: pageRef.current }),
    );
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  useEffect(() => {
    if (!permissions.loaded) return;
    devlog('info', 'onboarding.permissions', {
      step,
      microphone: permissions.microphone,
      keyboardEnabled: permissions.keyboardEnabled,
      keyboardSelected: permissions.keyboardSelected,
      keyboardFullAccess: permissions.keyboardFullAccess,
      keyboardLastSeenAt: permissions.keyboardLastSeenAt,
    });
  }, [permissions]);

  return (
    // Practice page does not scroll, shrinks with the keyboard, and operates on the same line as the progress bar.
    // The switch page that appears during practice also does not scroll: the input box is hidden at the bottom of the page. When scrolling is possible, the focus will bring the entire page to the top, and the title and progress bar will scroll out of sight.
    <Screen
      fixed={practicing || interrupted}
      style={[styles.screen, practicing && styles.screenPractice]}
    >
      {!practicing && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ flex: 1 }}>
            <Progress value={progressValue} />
          </View>
          <Text localize={false} style={{ color: theme.muted, fontSize: 12 }}>
            {position + 1} / {visibleSteps.length}
          </Text>
        </View>
      )}
      <View style={[styles.body, practicing && styles.bodyPractice]}>{renderStep()}</View>
    </Screen>
  );

  function renderStep(): React.JSX.Element {
    if (undecided) return <View />;
    if (shown === ONBOARDING_STEPS.microphone) {
      // The Android native permission API cannot distinguish between 'never asked' and 'denied' solely through checkSelfPermission.
      // To enter for the first time, a standard permission pop-up must be triggered. Only after the user explicitly refuses will they be directed to system settings.
      const denied =
        permissions.microphone === 'denied' &&
        (platform !== 'android' || microphoneRequestAttempted);
      return (
        <MicrophonePage
          denied={denied}
          onPress={async () => {
            if (denied) {
              await openSettingsWithGuide('microphone');
              return;
            }
            // Marked only once the prompt has been answered: while it is still up, the permission reads as
            // denied (HarmonyOS reports a never-asked permission that way), and the page must not switch to
            // "Go to Settings" behind the prompt.
            const granted = await mobileRuntime.requestMicrophonePermission();
            setMicrophoneRequestAttempted(true);
            setPermissions((current) => ({
              ...current,
              microphone: granted ? 'granted' : 'denied',
            }));
          }}
        />
      );
    }
    if (shown === ONBOARDING_STEPS.addKeyboard) {
      return (
        <KeyboardPage
          incomplete={keyboardSetupAttempted && !permissions.keyboardEnabled}
          onPress={() => {
            setKeyboardSetupAttempted(true);
            void openSettingsWithGuide('keyboard');
          }}
        />
      );
    }
    if (shown === ONBOARDING_STEPS.fullAccess) {
      return <FullAccessPage onPress={() => void openSettingsWithGuide('fullAccess')} />;
    }
    if (shown === ONBOARDING_STEPS.switchKeyboard) {
      return (
        <SwitchKeyboardStep
          missingFullAccess={platform === 'ios' && !permissions.keyboardFullAccess}
          onOpenSettings={() => void mobileRuntime.openKeyboardSettings()}
          onShowPicker={() => void mobileRuntime.showKeyboardPicker()}
        />
      );
    }
    if (shown === ONBOARDING_STEPS.typingKeyboards) {
      return (
        <TypingKeyboardStep
          confirmed={onboardingStepConfirmed(progress, ONBOARDING_STEPS.typingKeyboards)}
          onContinue={() => next()}
        />
      );
    }
    if (shown === ONBOARDING_STEPS.intro) {
      return (
        <FeatureIntro
          description="mobile.onboarding.intro.description"
          onContinue={() => next()}
          title="认识 Pressay"
        />
      );
    }
    if (shown === ONBOARDING_STEPS.spokenLanguage) {
      return (
        <SpokenLanguageStep
          confirmed={onboardingStepConfirmed(progress, ONBOARDING_STEPS.spokenLanguage)}
          onContinue={() => next()}
        />
      );
    }
    if (shown === ONBOARDING_STEPS.translationLanguage) {
      return (
        <TranslationLanguageStep
          confirmed={onboardingStepConfirmed(progress, ONBOARDING_STEPS.translationLanguage)}
          // None selected, so skipping both translation practice and translation.
          onContinue={(count) => next(count > 0 ? 0 : 1)}
        />
      );
    }
    if (interrupted) {
      return (
        <SwitchKeyboardStep
          missingFullAccess={platform === 'ios' && !permissions.keyboardFullAccess}
          onOpenSettings={() => void mobileRuntime.openKeyboardSettings()}
          onShowPicker={() => void mobileRuntime.showKeyboardPicker()}
        />
      );
    }
    if (shown === ONBOARDING_STEPS.practice) {
      return (
        <DictationPracticeStep
          progressValue={progressValue}
          onComplete={completeStep}
          onContinue={() => next()}
        />
      );
    }
    if (shown === ONBOARDING_STEPS.translationPractice) {
      return (
        <TranslationPracticeStep
          progressValue={progressValue}
          onComplete={completeStep}
          onContinue={() => next()}
        />
      );
    }
    if (shown === ONBOARDING_STEPS.commandPractice) {
      return (
        <CommandPracticeStep
          progressValue={progressValue}
          onComplete={completeStep}
          onContinue={() => next()}
        />
      );
    }
    return <FinishStep onContinue={() => next()} />;
  }
}

/**
 * Switch to Pressay: iOS is identical to Typeless, with no visible input fields within the page.
 * A zero-height input field captures the focus, keeping the keyboard visible on the screen. Press and hold the Earth key to switch between options. The keyboard appears immediately, indicating full access.
 * Android switches from the system input method selector. It uses an outer polling mechanism, and the switch is automatically advanced once successful.
 * HarmonyOS switches like iOS: hold the globe key under the keyboard and pick Pressay from the system menu. Its
 * programmatic picker (`showOptionalInputMethods`) is an unstyled developer dialog, so it is not used. Also shown on
 * the home screen's switch gate.
 */
export function SwitchKeyboardStep({
  missingFullAccess,
  onOpenSettings,
  onShowPicker,
}: {
  missingFullAccess: boolean;
  onOpenSettings(): void;
  onShowPicker(): void;
}): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const focusKeeper = useRef<TextInput>(null);
  // The lost focus during uninstallation is not regained: The keyboard is only folded up once as the page moves away.
  const leaving = useRef(false);
  useEffect(
    () => () => {
      leaving.current = true;
    },
    [],
  );
  // When returning from settings or the background, the focus may have been lost, and the keyboard will be closed. Resuming the foreground will re-focus the screen.
  useEffect(() => {
    if (Platform.OS !== 'ios' && !IS_HARMONY) return undefined;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') focusKeeper.current?.focus();
    });
    return () => subscription.remove();
  }, []);
  if (Platform.OS === 'android') {
    return (
      <PermissionPage
        buttonLabel="切换键盘"
        description="点下方「切换键盘」，然后选择 Pressay。"
        onPress={onShowPicker}
        title="切换到 Pressay"
      >
        {/* The same diagram as the default keyboard switch page on the homepage. */}
        <View style={styles.switchArt}>
          <SwitchKeyboardArt />
        </View>
      </PermissionPage>
    );
  }
  return (
    <View style={styles.switchPage}>
      <Heading align="center">
        <Text style={{ color: theme.muted }}>键盘已安装！</Text>
        {/* Separate the two English sentences with one space. Chinese uses no intervening space. */}
        {locale === 'en-US' ? ' ' : ''}
        切换键盘以激活 Pressay。
      </Heading>
      {/*
       * When the diagram area is too small, scroll within its range: when full access is disabled, an additional prompt card appears, with a small screen that pops up on the keyboard.
       * The centered overflowed content will push down the "Go to Settings" button (appears in both "Full Screen App" on iPhone and iPad).
       */}
      <ScrollView
        bounces={false}
        contentContainerStyle={styles.switchBody}
        keyboardDismissMode="none"
        keyboardShouldPersistTaps="always"
        style={styles.switchScroll}
      >
        {/* Tip: The hint appears before the diagram. If there isn't enough space, the first thing you see is "Why it can't be cut through". Scroll down to see the diagram. */}
        {missingFullAccess ? (
          <Notice status="warning">
            <Notice.Indicator />
            <Notice.Content>
              <Notice.Title>{translate(locale, '还没有完全访问')}</Notice.Title>
              <Notice.Description>
                {translate(
                  locale,
                  '开启完全访问后，Pressay 才能在任何 App 里工作。开启后回到这里，再切换一次。',
                )}
              </Notice.Description>
            </Notice.Content>
          </Notice>
        ) : null}
        <GlobeMenuArt />
        <Text style={styles.switchHint}>
          按住下面的{' '}
          <View key="globe" style={styles.switchHintGlobe}>
            <Icon color={theme.foreground} name="globe" size={16} />
          </View>{' '}
          键。选择 Pressay。
        </Text>
      </ScrollView>
      {missingFullAccess ? <Button label="前往设置" onPress={onOpenSettings} /> : null}
      {/* Keyboard Anchor: Not visible, not accessible to screen readers, captures focus when out of focus (same as Typeless). */}
      <Input
        accessibilityElementsHidden
        autoCorrect={false}
        autoFocus
        background={null}
        importantForAccessibility="no-hide-descendants"
        onBlur={() => {
          if (!leaving.current) focusKeeper.current?.focus();
        }}
        ref={focusKeeper}
        style={styles.focusKeeper}
        value=""
      />
    </View>
  );
}

/**
 * Add typing keyboard: The list for a newly installed system only has a voice interface. This step adds the recommended typing interface to the toggle bar.
 * Check to keep it local first, and enter the list on the keyboard during confirmation; skip the unmodified list, and you can still add items on the set keyboard page later.
 */
function TypingKeyboardStep({
  confirmed,
  onContinue,
}: {
  confirmed: boolean;
  onContinue(): void;
}): React.JSX.Element {
  const { state, dispatch } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const enabled = state.device.keyboards;
  const [draft, setDraft] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  /** The keyboard picked from the "Add New Keyboard" panel: Select it to add to the list, and unselect it to keep it in the list and re-select it later. */
  const [picked, setPicked] = useState<string[]>([]);
  const recommended = useMemo(() => recommendedTypingKeyboards(systemLocaleTag()), []);
  const selected = draft ?? onboardingTypingKeyboards({ enabled, recommended, confirmed });
  const changes = typingKeyboardChanges(enabled, selected);
  // Only recommended items, enabled typing surfaces, and selected keyboards are listed; the rest can be selected from the full directory via "Add New Keyboard".
  const listed = new Set([
    ...enabled.filter(isTypingKeyboard).map((entry) => entry.id),
    ...recommended,
    ...picked,
    ...selected,
  ]);

  const toggle = (id: string) => {
    setDraft(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]);
  };
  const confirm = () => {
    for (const entry of changes.add) dispatch({ type: 'keyboard-add', entry });
    for (const id of changes.remove) dispatch({ type: 'keyboard-remove', id });
    onContinue();
  };

  return (
    <View style={styles.fill}>
      <View style={styles.shortContent}>
        <StepHeading
          description="Pressay 键盘默认只有语音。添加打字键盘后，可以在键盘顶部的切换条里随时切换。"
          title="mobile.onboarding.typing.optional"
        />
        <Card style={{ marginTop: 18 }}>
          <Row icon="mic" title="mobile.onboarding.voice" value="mobile.onboarding.default" />
        </Card>
        <View style={styles.optionGrid}>
          <CheckList
            onToggle={toggle}
            options={KEYBOARD_CATALOG.filter((item) => listed.has(item.entry.id)).map((item) => {
              const layout = item.layoutLabel ? translate(locale, item.layoutLabel) : '';
              return {
                key: item.entry.id,
                // Same origin as the visible text: The name remains in its native language without translation. The layout is determined according to the interface language.
                label: item.name,
                description: layout || undefined,
                accessibilityLabel: [item.name, layout].filter(Boolean).join(' '),
                checked: selected.includes(item.entry.id),
              };
            })}
          />
        </View>
        <TextLink label="添加新键盘" onPress={() => setAdding(true)} role="button" />
        <Text style={styles.help}>之后随时可以在设置的「Pressay 键盘」里增删和排序。</Text>
      </View>
      <KeyboardAddSheet
        exclude={[...listed]}
        onClose={() => setAdding(false)}
        onPick={(entry) => {
          setPicked((current) => [...current, entry.id]);
          setDraft([...selected, entry.id]);
          setAdding(false);
        }}
        visible={adding}
      />
      <View style={styles.buttonStack}>
        <Button label={changes.add.length > 0 ? '添加并继续' : '继续'} onPress={confirm} />
        {changes.add.length > 0 ? (
          <Button label="跳过" onPress={onContinue} variant="ghost" />
        ) : null}
      </View>
    </View>
  );
}

function FeatureIntro({
  title,
  description,
  onContinue,
}: {
  title: string;
  description: string;

  onContinue(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.fill}>
      <View style={{ flexGrow: 1, paddingTop: 48 }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 18,
            marginBottom: 24,
          }}
        >
          <SoundBars />
          <BrandMark size={48} />
          <SoundBars />
        </View>
        <StepHeading description={description} title={title} />
        <Card style={{ marginTop: 24 }}>
          <Row icon="mic" title="mobile.onboarding.tap" value="mobile.onboarding.dictation" />
          <Row icon="globe" title="mobile.onboarding.swipe" value="mobile.onboarding.translate" />
          <Row
            icon="sparkle"
            title="mobile.onboarding.write"
            value="mobile.onboarding.command_label"
          />
        </Card>
      </View>{' '}
      <Button label="开始体验" onPress={onContinue} />
    </View>
  );
}

/**
 * Successful termination of the run for the keyboard-only mode: The mode matches this page, and the host app is in the foreground.
 * Typing or modifying text within the practice box does not count. For iOS, the result is determined by the host app; for Android, it is notified when the IME writes into the input box of this app.
 */
function useKeyboardRunCompletion(mode: KeyboardPracticeMode, onComplete: () => void): boolean {
  const { onKeyboardRunSucceeded } = useApp();
  const [done, setDone] = useState(false);
  useEffect(
    () =>
      onKeyboardRunSucceeded((runMode) => {
        if (runMode !== mode || AppState.currentState !== 'active') return;
        setDone(true);
        onComplete();
      }),
    [mode, onComplete, onKeyboardRunSucceeded],
  );
  return done;
}

/** Return from the background and refocus on the practice box, bring the keyboard back (same as Typeless); page focus is handled by `autoFocus`. */
/** Practice page checks the current input method: Once per second, checks again when the keyboard appears; if not readable, it will be `unknown`, without interruption. */
/** Pages of the permission phase: The system automatically moves forward if the report is satisfactory, no marking is done until the answer is given. */
const PERMISSION_GATE_STEPS: ReadonlySet<number> = new Set([
  ONBOARDING_STEPS.microphone,
  ONBOARDING_STEPS.addKeyboard,
  ONBOARDING_STEPS.fullAccess,
  ONBOARDING_STEPS.switchKeyboard,
]);

function useCurrentKeyboard(active: boolean): 'pressay' | 'other' | 'unknown' {
  const [kind, setKind] = useState<'pressay' | 'other' | 'unknown'>('unknown');
  useEffect(() => {
    if (!active) {
      setKind('unknown');
      return undefined;
    }
    let cancelled = false;
    let lastRead: 'pressay' | 'other' | 'unknown' | null = null;
    const check = (): void => {
      if (AppState.currentState !== 'active') return;
      mobileRuntime
        .currentKeyboard()
        .then((next) => {
          if (cancelled) return;
          if (next !== lastRead)
            devlog('info', 'onboarding.current_keyboard', {
              read: next,
              previous: lastRead ?? 'none',
            });
          lastRead = next;
          setKind(next);
        })
        .catch(() => undefined);
    };
    check();
    const timer = setInterval(check, 1_000);
    const shown = Keyboard.addListener('keyboardDidShow', check);
    return () => {
      cancelled = true;
      clearInterval(timer);
      shown.remove();
    };
  }, [active]);
  return kind;
}

/**
 * Guided Teaching Marker: The practice page is refreshed per second on the front end, even before results are obtained; displayed on the keyboard.
 * Back to the background will trigger the deletion; leaving the page (including receiving results) will also trigger deletion. The keyboard only recognizes refreshes within five seconds. Even if the host app exits unexpectedly, no residual data will be retained.
 */
function useOnboardingCoach(mode: KeyboardPracticeMode | null): void {
  useEffect(() => {
    if (!mode) return undefined;
    const refresh = (): void => {
      mobileRuntime
        .setOnboardingCoach(AppState.currentState === 'active' ? mode : null)
        .catch(() => undefined);
    };
    refresh();
    const timer = setInterval(refresh, 1_000);
    const subscription = AppState.addEventListener('change', refresh);
    return () => {
      clearInterval(timer);
      subscription.remove();
      mobileRuntime.setOnboardingCoach(null).catch(() => undefined);
    };
  }, [mode]);
}

function usePracticeInputFocus(): React.RefObject<TextInput | null> {
  const ref = useRef<TextInput>(null);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') ref.current?.focus();
    });
    return () => subscription.remove();
  }, []);
  return ref;
}

/**
 * In the description, the key marked on the keyboard is the voice key (the same microphone as the capsule). The command is the "Help Me Write" key.
 * The interface copy is marked with `{key}` at its position.
 */
function VoiceKeyInstruction({
  text,
  glyph = 'mic',
}: {
  text: string;
  glyph?: 'mic' | 'write';
}): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [before, after = ''] = translate(locale, text).split('{key}');
  return (
    <Text
      accessibilityLabel={translate(locale, text).replace(
        '{key}',
        translate(
          locale,
          glyph === 'write' ? 'mobile.onboarding.write_key' : 'mobile.onboarding.voice_key',
        ),
      )}
      localize={false}
      style={styles.practiceDescription}
    >
      {before}
      <View style={styles.voiceKeyGlyph}>
        <Image
          source={glyph === 'write' ? keyboardWrite : keyboardMic}
          style={styles.voiceKeyMic}
        />
      </View>
      {after}
    </Text>
  );
}

/** Bold-colored text "Check Pressay" followed by a sentence describing what it has done for you. */
function PracticeSuccess({ text }: { text: string }): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <Text localize={false} style={styles.practiceSuccess}>
      <Text localize={false} style={styles.practiceSuccessPrefix}>
        {translate(locale, 'mobile.onboarding.practice.success_prefix')}
      </Text>{' '}
      {translate(locale, text)}
    </Text>
  );
}

/**
 * Practice Box: HeroUI `Card` Top App Title (original color icon with App name, same as Typeless and desktop guidance)
 * HeroUI `TextArea`. Please place it at the bottom according to the content height before reading. After reading, fill the space below the instructions (`grow`). If the text extends beyond, scroll within the box.
 */
function PracticeAppCard({
  icon,
  name,
  grow,
  children,
}: {
  icon: number;
  name: string;
  grow: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <Card style={[styles.practiceCard, grow && styles.practiceGrow]}>
      <View style={styles.practiceCardHeader}>
        <Image source={icon} style={styles.practiceCardIcon} />
        <Text localize={false} style={styles.practiceCardName}>
          {name}
        </Text>
      </View>
      {children}
    </Card>
  );
}

interface PracticeStepProps {
  progressValue: number;
  onComplete(): void;
  onContinue(): void;
}

/** Progress and operations are fixed at the top of the page, the description area is expandable, and the practice box is close to the keyboard. */
function PracticePage({
  guide,
  success,
  done,
  progressValue,
  onContinue,
  card,
}: {
  guide: React.ReactNode;
  success: React.ReactNode;
  done: boolean;
  progressValue: number;
  onContinue(): void;
  card: React.ReactNode;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.practice}>
      <View style={styles.practiceHeader}>
        <View style={styles.practiceProgress}>
          <Progress value={progressValue} />
        </View>
        <Button
          label={done ? '继续' : '跳过'}
          onPress={onContinue}
          size="sm"
          style={styles.practiceAction}
          variant={done ? 'primary' : 'ghost'}
        />
      </View>
      {done ? (
        success
      ) : (
        <ScrollView
          bounces={false}
          contentContainerStyle={styles.practiceGuide}
          keyboardDismissMode="none"
          keyboardShouldPersistTaps="always"
          style={styles.practiceScrollView}
        >
          {guide}
        </ScrollView>
      )}
      {card}
    </View>
  );
}

/**
 * Oral practice (move items according to the Typeless moving port page): The Gmail practice box, explanatory sentences, sample sentences, and completion sentences all retain their original texts.
 * There are no voice keys on this page. When you move to the next page, the practice box will focus, and the keyboard will pop up. Use the voice keys on the Pressay keyboard to read the sample; the results should be written into the practice box using the keyboard.
 */
function DictationPracticeStep({
  progressValue,
  onComplete,
  onContinue,
}: PracticeStepProps): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [text, setText] = useState('');
  const done = useKeyboardRunCompletion('dictation', onComplete);
  // The markers are focused before the practice box: they are read as soon as the keyboard is present.
  useOnboardingCoach(done ? null : 'dictation');
  const inputRef = usePracticeInputFocus();
  return (
    <PracticePage
      done={done}
      progressValue={progressValue}
      guide={
        <>
          <VoiceKeyInstruction text="mobile.onboarding.practice.description" />
          {/* The sample to be read follows the same format as the instruction examples: a gray vertical line with italic font on the left, without additional labels. */}
          <Text style={styles.practiceQuote}>mobile.onboarding.practice.sample</Text>
        </>
      }
      onContinue={onContinue}
      success={<PracticeSuccess text="mobile.onboarding.practice.success" />}
      card={
        <PracticeAppCard grow={done} icon={gmailIcon} name="Gmail">
          <TextArea
            accessibilityLabel={translate(locale, 'mobile.onboarding.practice.input')}
            autoFocus
            onChangeText={setText}
            ref={inputRef}
            style={[styles.practiceInput, done && styles.practiceGrow]}
            value={text}
            variant="secondary"
          />
        </PracticeAppCard>
      }
    />
  );
}

/**
 * Translation practice (follow the Typeless mobile translation page): Hold the voice key and slide it up to the target language, then release it. Read the sample text, and click the voice key again.
 * The software development notes were typed into the WhatsApp chat box. Only the voice key on the keyboard was visible behind a mask, and the bubble taught users to "long press"; clicking on it did not run anything, only changed the prompt.
 * Only the translation run is recognized: words spoken orally and written down are not valid.
 */
function TranslationPracticeStep({
  progressValue,
  onComplete,
  onContinue,
}: PracticeStepProps): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [text, setText] = useState('');
  const done = useKeyboardRunCompletion('translation', onComplete);
  useOnboardingCoach(done ? null : 'translation');
  const inputRef = usePracticeInputFocus();
  return (
    <PracticePage
      done={done}
      progressValue={progressValue}
      guide={
        <>
          <VoiceKeyInstruction text="mobile.onboarding.translation_practice.description" />
          <Text style={styles.practiceQuote}>mobile.onboarding.translation_practice.sample</Text>
        </>
      }
      onContinue={onContinue}
      success={<PracticeSuccess text="mobile.onboarding.translation_practice.success" />}
      card={
        <PracticeAppCard grow={done} icon={whatsappIcon} name="WhatsApp">
          <TextArea
            accessibilityLabel={translate(locale, 'mobile.onboarding.translation_practice.input')}
            autoFocus
            onChangeText={setText}
            ref={inputRef}
            style={[styles.practiceInput, done && styles.practiceGrow]}
            value={text}
            variant="secondary"
          />
        </PracticeAppCard>
      }
    />
  );
}

/**
 * Instruction Exercise (Move to the Typeless Mobile Editor Page): No need to select first; just press the "Help Me Write" key on the keyboard when moving to the next page.
 * State a writing requirement, then press the voice key to end. The keyboard will insert the written content into the empty WhatsApp practice box.
 * Select the text first, then click to rewrite the selection according to the official rules. This also counts as a successful command. The determination of selection freezing and writing back is handled by the keyboard.
 */
function CommandPracticeStep({
  progressValue,
  onComplete,
  onContinue,
}: PracticeStepProps): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [text, setText] = useState('');
  const done = useKeyboardRunCompletion('command', onComplete);
  useOnboardingCoach(done ? null : 'command');
  const inputRef = usePracticeInputFocus();
  return (
    <PracticePage
      done={done}
      progressValue={progressValue}
      guide={
        <>
          <VoiceKeyInstruction glyph="write" text="mobile.onboarding.command.description" />
          {/* Left-side gray vertical line in italic, no additional "then say" tag. */}
          <Text style={styles.practiceQuote}>mobile.onboarding.command.instruction</Text>
        </>
      }
      onContinue={onContinue}
      success={<PracticeSuccess text="mobile.onboarding.command.success" />}
      card={
        <PracticeAppCard grow={done} icon={whatsappIcon} name="WhatsApp">
          <TextArea
            accessibilityLabel={translate(locale, '指令练习文本')}
            autoFocus
            onChangeText={setText}
            ref={inputRef}
            style={[styles.practiceInput, done && styles.practiceGrow]}
            value={text}
            variant="secondary"
          />
        </PracticeAppCard>
      }
    />
  );
}

/**
 * It is recommended to fill in the interface settings in this step, rather than making a permanent decision: `confirmed` is determined by the boot progress.
 * Only the saved value is echoed after confirmation once; an empty array uses the default product settings. Reconfirmation does not replenish the selected tags.
 */
function SpokenLanguageStep({
  confirmed,
  onContinue,
}: {
  confirmed: boolean;
  onContinue(): void;
}): React.JSX.Element {
  const { state, updatePreferences } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const saved = selectPreferences(state).spokenLanguages;
  // The selected points within the page remain local. Confirmation can be done by writing to the account at once (to avoid PATCH operations with each click).
  const [draft, setDraft] = useState<string[] | null>(null);
  const chosen = draft ?? saved;
  const shown = onboardingSpokenLanguages({ chosen, dismissed, confirmed });
  const languages = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return TRANSCRIPTION_LANGUAGES.filter(
      (language) =>
        !needle ||
        language.native.toLocaleLowerCase().includes(needle) ||
        language.english.toLocaleLowerCase().includes(needle) ||
        localizedLanguageName(locale, language.code).toLocaleLowerCase().includes(needle),
    );
  }, [locale, query]);

  const toggle = (code: string) => {
    const next = chosen.includes(code)
      ? chosen.filter((item) => item !== code)
      : [...chosen, code].slice(0, MAX_SPOKEN_LANGUAGES);
    setDismissed((current) => current.filter((item) => item !== code));
    setDraft(next);
  };
  const removeEffective = (code: string) => {
    if (chosen.includes(code)) {
      setDraft(chosen.filter((item) => item !== code));
    } else {
      setDismissed((current) => [...new Set([...current, code])]);
    }
  };

  return (
    <View style={styles.fill}>
      <View>
        <StepHeading
          description="选择 0–3 种常用语言。空余位置会推荐中文和英文，确认前都可以删除。"
          title="你通常说什么语言？"
        />
        <Card style={styles.languageSummary}>
          <Text style={styles.sampleLabel}>将用于识别</Text>
          <View style={styles.languagePills}>
            {shown.length === 0 ? (
              <Text style={styles.help}>
                {translate(locale, 'mobile.settings.dictation_languages.default', {
                  languages: formatList(
                    locale,
                    resolveSpokenLanguages([]).map((code) => localizedLanguageName(locale, code)),
                  ),
                })}
              </Text>
            ) : (
              shown.map((code) => (
                <Pill
                  key={code}
                  // The entire document contains placeholders, formatted at once: The entire string formed by concatenation does not have any dictionary entry that can recognize it.
                  // Therefore, the “· Recommended” text is displayed in Chinese on both English and Traditional Chinese interfaces. The only option selected is the language name itself; it doesn’t actually represent any meaningful data or information.
                  label={
                    chosen.includes(code)
                      ? localizedLanguageName(locale, code)
                      : translate(locale, '{language} · 推荐', {
                          language: localizedLanguageName(locale, code),
                        })
                  }
                  localize={false}
                  onPress={() => removeEffective(code)}
                  removable
                  selected
                />
              ))
            )}
          </View>
        </Card>
        {/* The operations in this language card group are not consecutive, do not take `secondary`, take `tertiary`. */}
        <Button
          label="选择常用语言"
          onPress={() => setPickerOpen(true)}
          style={styles.languagePickerButton}
          variant="tertiary"
        />
        {/* The panel is placed in the section at the top of the page. If placed at the bottom, it will take up one extra space when using `space-between`. The "Confirm and Continue" button should be positioned halfway down the screen, rather than at the bottom like the other steps. */}
        <Sheet
          onClose={() => {
            setPickerOpen(false);
            setQuery('');
          }}
          title="选择常用语言"
          visible={pickerOpen}
        >
          <Field onChangeText={setQuery} placeholder="搜索语言" value={query} />
          <Text localize={false} style={styles.limit}>
            {translate(locale, '最多选择 {max} 种 · 当前 {count}/{max}', {
              count: chosen.length,
              max: MAX_SPOKEN_LANGUAGES,
            })}
          </Text>
          <Card style={{ marginTop: 18 }}>
            <Row icon="mic" title="mobile.onboarding.voice" value="mobile.onboarding.default" />
          </Card>
          <View style={styles.optionGrid}>
            <CheckList
              onToggle={toggle}
              options={languages.map((language) => {
                const checked = chosen.includes(language.code);
                return {
                  key: language.code,
                  label: localizedLanguageName(locale, language.code),
                  checked,
                  disabled: !checked && chosen.length >= MAX_SPOKEN_LANGUAGES,
                };
              })}
            />
          </View>
        </Sheet>
      </View>
      <Button
        label="确认并继续"
        onPress={() => {
          void updatePreferences({ spokenLanguages: shown }).catch(() => undefined);
          onContinue();
        }}
      />
    </View>
  );
}

/**
 * Recommended translation targets only prefill the onboarding selection before confirmation and when the account has no saved targets.
 * The addition and deletion sorting within the page remains local first, then click "Continue" to write it into the account.
 */
function TranslationLanguageStep({
  confirmed,
  onContinue,
}: {
  confirmed: boolean;
  onContinue(count: number): void;
}): React.JSX.Element {
  const { state, updatePreferences } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const preferences = selectPreferences(state);
  const [draft, setDraft] = useState<string[] | null>(null);
  const shown =
    draft ??
    onboardingTranslationLanguages({ saved: preferences.translationLanguages, confirmed, locale });
  return (
    <View style={styles.fill}>
      <View>
        <StepHeading
          description="mobile.onboarding.translation.description"
          title="mobile.onboarding.translation.title"
        />
        <View style={styles.languageSummary}>
          <TranslationLanguagesEditor languages={shown} onChange={setDraft} />
        </View>
      </View>
      <Button
        label="确认并继续"
        onPress={() => {
          void updatePreferences(
            translationLanguagesPatch(shown, preferences.lastTranslationLanguage),
          ).catch(() => undefined);
          onContinue(shown.length);
        }}
      />
    </View>
  );
}

function FinishStep({ onContinue }: { onContinue(): void }): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.fill}>
      <View style={[styles.center, styles.shortContent]}>
        <View
          style={{
            borderRadius: 32,
            padding: 6,
            borderWidth: 3,
            borderColor: theme.accent,
            marginBottom: 26,
          }}
        >
          <Icon color={theme.accent} name="check" size={48} />
        </View>
        {/* Same sentence as the Hero on the website homepage. */}
        <Heading align="center">mobile.onboarding.finish.ready</Heading>
        <Text style={styles.description}>mobile.onboarding.finish.description</Text>
      </View>
      <Button label="开始使用" onPress={onContinue} />
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { paddingTop: 10 },
    // No fixed minimum height: The scrolling container has filled up one screen. Setting a fixed height would result in extra blank space on each page on shorter screens.
    body: { flex: 1, paddingTop: 20 },
    // Practice page retracts with keyboard: Both the top and bottom of the page are tightened, leaving space for the practice box.
    screenPractice: { paddingBottom: 12 },
    bodyPractice: { paddingTop: 0 },
    fill: { flex: 1, justifyContent: 'space-between', gap: 24 },
    shortContent: { flexGrow: 1, justifyContent: 'center', paddingBottom: 32 },
    switchArt: { marginTop: 28 },
    // HeroUI title level text-3xl, semibold, tracking-tight.
    // Use HeroUI `body` at 16/28 for subdued copy, matching the page introduction.
    description: {
      fontSize: 16,
      lineHeight: 28,
      color: theme.muted,
      textAlign: 'center',
      marginTop: 12,
    },
    buttonStack: { gap: 10 },
    help: { fontSize: 12, textAlign: 'center', color: theme.muted, marginTop: 4 },
    switchPage: { flex: 1, gap: 24 },
    switchScroll: { flex: 1 },
    switchBody: { flexGrow: 1, justifyContent: 'center', gap: 16 },
    switchHint: { textAlign: 'center', fontSize: 16, lineHeight: 26, color: theme.muted },
    switchHintGlobe: {
      width: 24,
      height: 24,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceSecondary,
      transform: [{ translateY: 6 }],
    },
    focusKeeper: { height: 0, minHeight: 0, padding: 0, borderWidth: 0, opacity: 0 },
    optionGrid: { gap: 12, marginTop: 24 },
    languageSummary: { padding: 16, marginTop: 20 },
    languagePills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    languagePickerButton: { marginTop: 12 },
    limit: { fontSize: 12, color: theme.muted, marginTop: 16, textAlign: 'center' },
    center: { alignItems: 'center' },
    heroMark: {
      width: 150,
      height: 150,
      borderRadius: 40,
      backgroundColor: theme.surfaceSecondary,
      justifyContent: 'center',
      alignItems: 'center',
      marginTop: 22,
    },
    introHeroMark: { width: 120, height: 120, borderRadius: 32, marginTop: 8 },
    heroSpark: { position: 'absolute', right: -38, top: 12 },
    pills: { flexDirection: 'row', gap: 8, marginTop: 25 },
    practice: { flex: 1, gap: 12 },
    practiceScrollView: { flex: 1 },
    practiceGuide: { gap: 10 },
    practiceGrow: { flex: 1 },
    sampleLabel: { fontSize: 12, color: theme.muted, fontWeight: '500', marginBottom: 8 },
    practiceDescription: { fontSize: 15, lineHeight: 22, color: theme.muted, textAlign: 'center' },
    // Same color and icon as the voice capsule on the keyboard (keyboard/theme.ts with float / floatForeground), reduced to one line of text height, embedded within the explanatory sentence.
    voiceKeyGlyph: {
      width: 34,
      height: 20,
      borderRadius: 10,
      backgroundColor: theme.float,
      alignItems: 'center',
      justifyContent: 'center',
      transform: [{ translateY: 4 }],
    },
    voiceKeyMic: { width: 13, height: 13, tintColor: theme.floatForeground },
    // The practice box is positioned at the bottom outside the scroll area: Before reading, it fills the height according to the content; after reading (practiceGrow), it fills the entire height below the instructions. Text that exceeds this height will scroll within the box.
    practiceCard: { padding: 12, gap: 10 },
    practiceCardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      height: 28,
      paddingLeft: 4,
    },
    practiceCardIcon: { width: 20, height: 20, borderRadius: 5 },
    practiceCardName: { fontSize: 14, fontWeight: '600', color: theme.foreground },
    // HeroUI TextArea defaults to a high height. The practice box will expand as the content grows (filled by practiceGrow after reading); the padding and color are set to the default values of the component.
    practiceInput: { height: 'auto', minHeight: 64, fontSize: 17, lineHeight: 25 },
    practiceValues: { gap: 6, paddingHorizontal: 4 },
    practiceValueRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    practiceValueCheck: { marginTop: 2 },
    practiceValueText: {
      flex: 1,
      fontSize: 15,
      lineHeight: 22,
      fontWeight: '600',
      color: theme.foreground,
    },
    practiceSuccess: { fontSize: 16, lineHeight: 24, color: theme.foreground, textAlign: 'center' },
    practiceSuccessPrefix: { color: theme.muted, fontWeight: '600' },
    practiceQuote: {
      fontSize: 17,
      lineHeight: 28,
      color: theme.foreground,
      fontStyle: 'normal',
      backgroundColor: theme.surface,
      padding: 16,
      borderRadius: 12,
      fontWeight: '500',
      borderLeftWidth: 2,
      borderLeftColor: theme.accent,
      paddingLeft: 12,
    },
    practiceHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    practiceProgress: { flex: 1 },
    practiceAction: { width: 96, minHeight: 44, paddingHorizontal: 12 },
    // Three columns equaled, numerical text abbreviated in single lines: English numerical values do not overlap on narrow screens (as seen on actual devices).
  });
