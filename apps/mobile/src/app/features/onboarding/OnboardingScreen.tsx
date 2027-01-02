import { formatList } from '../../../ui/list-format.localized';
import { TranslationLanguagesEditor } from '../../../ui/TranslationLanguagesEditor';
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
import { Alert as Notice, Input, Separator, TextArea } from 'heroui-native';
import {
  MAX_SPOKEN_LANGUAGES,
  TRANSCRIPTION_LANGUAGES,
  resolveSpokenLanguages,
} from '@pressay/contracts';

import { useApp } from '../../AppProvider';
// The App title icon at the top of the practice section uses the same material as the website (identical byte by byte, see tests/ui/onboarding.test.ts).
import gmailIcon from '../../../assets/app-icons/gmail.webp';
import whatsappIcon from '../../../assets/app-icons/whatsapp.webp';
// The illustration in the description shows the voice key on the keyboard: the same microphone as the keyboard capsule.
import keyboardMic from '../../../keyboard/icons/mic.png';
import keyboardWrite from '../../../keyboard/icons/write.png';
import { KEYBOARD_CATALOG, isTypingKeyboard } from '../../../domain/keyboard-catalog';
import {
  advanceOnboarding,
  ONBOARDING_FIRST_STEP,
  ONBOARDING_STEP_COUNT as STEP_COUNT,
  ONBOARDING_STEPS,
  onboardingGatePassed,
  voiceKeyboardEnabled,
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
} from '../../../domain/onboarding';
import { LiveSpeechSection } from '../settings/SettingsScreen';
import { selectPreferences } from '../../../domain/mobile-state';
import {
  onboardingTranslationLanguages,
  translationLanguagesPatch,
} from '../../../domain/translation-languages';
import { systemLocaleTag } from '../../../domain/mobile-store';
import { mobileRuntime, type KeyboardPracticeMode } from '../../../native/mobile-runtime';
import { IS_HARMONY } from '../../../native/platform';
import { devlog } from '../../../services/devlog';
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
} from '../../../ui/primitives';
import { KeyboardAddSheet } from '../../../ui/KeyboardAddSheet';
import { Icon } from '../../../ui/Icon';
import { StepHeading } from '../../../ui/StepHeading';
import { useOpenSettingsWithGuide } from '../../../ui/permission-guide/open-settings';
import { GlobeMenuArt } from '../../../ui/GlobeMenuArt';
import { SwitchKeyboardArt } from '../../../ui/SwitchKeyboardArt';
import { textSelection, useTheme, type Theme } from '../../../ui/theme';
import { Text, translate, useLocale } from '../../../ui/i18n';
import { localizedLanguageName } from '../../../ui/language-display';

/**
 * Each page of the practice section focuses on a specific exercise, and the current keyboard is displayed, similar to Typeless.
 * `ONBOARDING_ENABLE_KEYBOARD_STEPS` Synonym: Move between these two steps without using the keyboard; retract when leaving.
 */
const KEYBOARD_PRACTICE_STEPS: ReadonlySet<number> = new Set([
  ONBOARDING_STEPS.practice,
  ONBOARDING_STEPS.translationPractice,
  ONBOARDING_STEPS.commandPractice,
]);

export function OnboardingScreen({ onExit }: { onExit?: () => void }): React.JSX.Element {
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
  const [cursor, setCursor] = useState<number | null>(onExit ? ONBOARDING_STEPS.practice : null);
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
        keyboardEnabled: voiceKeyboardEnabled(info, IS_HARMONY),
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
    if (onExit) {
      if (step === ONBOARDING_STEPS.commandPractice) return onExit();
      const hasTargets = selectPreferences(state).translationLanguages.length > 0;
      moveTo(
        step === ONBOARDING_STEPS.practice && hasTargets
          ? ONBOARDING_STEPS.translationPractice
          : step + 1 + skip,
      );
      return;
    }
    writeProgress(advanceOnboarding(progress, step + skip));
    moveTo(Math.min(step + 1 + skip, STEP_COUNT - 1));
    if (step === STEP_COUNT - 1)
      void updatePreferences({ onboardingCompleted: true }).catch(() => undefined);
  };
  // If the actual result is obtained, this step is considered completed (onboarding「Practice」，aligned with Typeless mobile devices）：
  // Progress should be written on the spot, without waiting for the next point; the browsing position should be fixed on this page first. Otherwise, as the progress increases, the page will automatically jump to the next step.
  const completeStep = () => {
    if (onExit) return;
    setCursor(step);
    if (onboardingStepConfirmed(progress, step)) return;
    writeProgress(advanceOnboarding(progress, step));
  };

  // After passing the permission page, the permission is still missing: first display the missing page, then complete it to return to the original position.
  const missingGate = onboardingMissingGate(step, permissions);
  const shown = missingGate ?? step;
  const visibleSteps = onboardingVisibleSteps(platform);
  const position = Math.max(0, visibleSteps.indexOf(shown));
  const progressValue = onExit
    ? (step === ONBOARDING_STEPS.practice ? 1 : step === ONBOARDING_STEPS.commandPractice ? 3 : 2) /
      3
    : (position + 1) / visibleSteps.length;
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
      backdrop={shown === ONBOARDING_STEPS.finish ? 370 : false}
      fixed={practicing || interrupted}
      style={[styles.screen, practicing && styles.screenPractice]}
    >
      {onExit && <Button label="mobile.practice.exit" variant="ghost" size="sm" onPress={onExit} />}
      {!practicing && (
        <View style={styles.progress}>
          <Progress value={progressValue} />
        </View>
      )}
      <View style={practicing || interrupted ? styles.fixedBody : styles.body}>{renderStep()}</View>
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
    if (shown === ONBOARDING_STEPS.switchKeyboard || interrupted) {
      return (
        <SwitchKeyboardStep
          missingFullAccess={platform === 'ios' && !permissions.keyboardFullAccess}
          onOpenSettings={() => void openSettingsWithGuide('fullAccess')}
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
          confirmed={
            Boolean(onExit) ||
            onboardingStepConfirmed(progress, ONBOARDING_STEPS.translationLanguage)
          }
          replay={Boolean(onExit)}
          // None selected, so skipping both translation practice and translation.
          onContinue={(count) => next(count > 0 ? 0 : 1)}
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
    <View style={[styles.switchPage, missingFullAccess && styles.compactPage]}>
      <Heading align="start" style={[styles.switchTitle, missingFullAccess && styles.compactTitle]}>
        <Text style={{ color: theme.muted }}>键盘已安装！</Text>
        {'\n'}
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
        <View style={missingFullAccess ? styles.compactGuide : styles.switchGuide}>
          <GlobeMenuArt compact={missingFullAccess} />
          <Text style={[styles.switchHint, missingFullAccess && styles.compactHint]}>
            按住下面的{' '}
            <View key="globe" style={styles.switchHintGlobe}>
              <Icon color={theme.foreground} name="globe" size={19} />
            </View>{' '}
            键。选择 Pressay。
          </Text>
        </View>
      </ScrollView>
      {missingFullAccess ? <Button label="前往设置" onPress={onOpenSettings} /> : null}
      {/* Keyboard Anchor: Not visible, not accessible to screen readers, captures focus when out of focus (same as Typeless). */}
      <Input
        {...textSelection(theme)}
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
      <View>
        <StepHeading
          description="mobile.onboarding.typing.description"
          title="mobile.onboarding.typing.optional"
        />
        <View style={styles.options}>
          <CheckList
            footer={
              <Button
                icon={<Icon name="plus" color={theme.foreground} size={18} />}
                label="添加新键盘"
                onPress={() => setAdding(true)}
                style={styles.addKeyboard}
                variant="ghost"
              />
            }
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
        <Button label="继续" onPress={confirm} />
        <Button label="跳过" onPress={onContinue} variant="ghost" />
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
      <StepHeading description={description} title={title} />
      <View style={styles.gestures}>
        <View style={styles.gesture}>
          <View style={styles.voiceCapsule}>
            <Image source={keyboardMic} style={styles.introMic} />
          </View>
          <Text style={styles.gestureLabel}>mobile.onboarding.intro.start</Text>
        </View>
        <View style={styles.gesture}>
          <View style={styles.recordingRing}>
            <View style={styles.recording}>
              {[7, 14, 22, 34, 20, 13, 7].map((height, index) => (
                <View key={index} style={[styles.waveBar, { height }]} />
              ))}
            </View>
          </View>
          <Text style={styles.gestureLabel}>mobile.onboarding.intro.stop</Text>
        </View>
      </View>
      <Button label="继续" onPress={onContinue} />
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
      <View style={[styles.voiceKeyGlyph, glyph === 'write' && styles.writeKeyGlyph]}>
        <Image
          source={glyph === 'write' ? keyboardWrite : keyboardMic}
          style={[styles.voiceKeyMic, glyph === 'write' && styles.writeKeyIcon]}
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
      </Text>
      {locale === 'en-US' ? ' ' : '\n'}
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
      <Separator />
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
            {...textSelection(theme)}
            accessibilityLabel={translate(locale, 'mobile.onboarding.practice.input')}
            autoFocus
            background={null}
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
            {...textSelection(theme)}
            accessibilityLabel={translate(locale, 'mobile.onboarding.translation_practice.input')}
            autoFocus
            background={null}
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
            {...textSelection(theme)}
            accessibilityLabel={translate(locale, '指令练习文本')}
            autoFocus
            background={null}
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

  // The picker, removable chips and confirmation all refer to the same effective list.
  // Explicitly removing a saved recommendation must not add it back on the next render.
  const toggle = (code: string) => {
    if (shown.includes(code)) {
      setDismissed((current) => [...current, code]);
      setDraft(chosen.filter((item) => item !== code));
    } else if (shown.length < MAX_SPOKEN_LANGUAGES) {
      setDismissed((current) => current.filter((item) => item !== code));
      setDraft([...chosen, code]);
    }
  };

  return (
    <View style={styles.fill}>
      <View>
        <StepHeading
          description="mobile.onboarding.spoken.description"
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
                  onPress={() => toggle(code)}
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
        <LiveSpeechSection />
        {/* Keep the sheet with the list so that the footer remains pinned below it. */}
        <Sheet
          onClose={() => {
            setPickerOpen(false);
            setQuery('');
          }}
          description="mobile.language.picker_description"
          title="mobile.settings.dictation_languages"
          visible={pickerOpen}
        >
          <Field onChangeText={setQuery} placeholder="搜索语言" value={query} />
          <Text localize={false} style={styles.limit}>
            {translate(locale, '最多选择 {max} 种 · 当前 {count}/{max}', {
              count: shown.length,
              max: MAX_SPOKEN_LANGUAGES,
            })}
          </Text>
          <View style={styles.optionGrid}>
            <CheckList
              onToggle={toggle}
              options={languages.map((language) => {
                const checked = shown.includes(language.code);
                const label = localizedLanguageName(locale, language.code);
                const secondary = locale === 'en-US' ? language.native : language.english;
                return {
                  key: language.code,
                  label,
                  description: secondary !== label ? secondary : undefined,
                  checked,
                  disabled: !checked && shown.length >= MAX_SPOKEN_LANGUAGES,
                };
              })}
            />
          </View>
        </Sheet>
      </View>
      <Button
        label="继续"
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
  replay,
  confirmed,
  onContinue,
}: {
  confirmed: boolean;
  replay: boolean;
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
        <View style={styles.options}>
          <TranslationLanguagesEditor languages={shown} onChange={setDraft} />
        </View>
      </View>
      <Button
        label="继续"
        onPress={() => {
          if (!replay || draft !== null)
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
      <View style={styles.finish}>
        <BrandMark size={62} />
        <Heading align="center" style={styles.finishTitle}>
          mobile.onboarding.finish.ready
        </Heading>
        <Text style={styles.description}>mobile.onboarding.finish.description</Text>
      </View>
      <Button label="开始使用" onPress={onContinue} />
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { paddingHorizontal: 22, paddingBottom: 18 },
    progress: { height: 48, justifyContent: 'center' },
    body: { flexGrow: 1 },
    fixedBody: { flex: 1 },
    screenPractice: { paddingBottom: 13 },
    fill: { flexGrow: 1, justifyContent: 'space-between', gap: 24 },
    switchArt: { flexGrow: 1, justifyContent: 'center' },
    finish: { alignItems: 'center', flexGrow: 1, justifyContent: 'center', paddingVertical: 24 },
    finishTitle: { marginTop: 22, fontSize: 28, lineHeight: 36, letterSpacing: -0.7 },
    description: {
      fontSize: 16,
      lineHeight: 27,
      color: theme.muted,
      textAlign: 'center',
      marginTop: 14,
      maxWidth: 319,
    },
    buttonStack: { gap: 7 },
    help: { fontSize: 15, lineHeight: 22, color: theme.muted },
    switchPage: { flex: 1, gap: 16 },
    compactPage: { gap: 10 },
    compactTitle: { marginTop: 4, fontSize: 22, lineHeight: 28 },
    switchGuide: { gap: 16 },
    compactGuide: { flexDirection: 'row', gap: 12, alignItems: 'center' },
    compactHint: { flex: 1 },
    switchTitle: { marginTop: 18, fontSize: 25, lineHeight: 33, letterSpacing: -0.6 },
    switchScroll: { flex: 1 },
    switchBody: { flexGrow: 1, justifyContent: 'flex-end', gap: 16 },
    switchHint: { textAlign: 'center', fontSize: 16, lineHeight: 26, color: theme.foreground },
    switchHintGlobe: {
      width: 24,
      height: 24,
      alignItems: 'center',
      justifyContent: 'center',
      transform: [{ translateY: 4 }],
    },
    focusKeeper: {
      position: 'absolute',
      bottom: 0,
      height: 0,
      minHeight: 0,
      padding: 0,
      borderWidth: 0,
      opacity: 0,
    },
    options: { marginTop: 28 },
    optionGrid: { marginTop: 12 },
    addKeyboard: { justifyContent: 'flex-start', paddingLeft: 0 },
    languageSummary: { padding: 17, marginTop: 28 },
    languagePills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    languagePickerButton: { marginTop: 14 },
    limit: { fontSize: 14, lineHeight: 21, color: theme.muted, marginTop: 13 },
    gestures: {
      flexGrow: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      paddingVertical: 32,
    },
    gesture: { flex: 1, alignItems: 'center', gap: 33 },
    voiceCapsule: {
      height: 58,
      width: '100%',
      maxWidth: 126,
      borderRadius: 45,
      backgroundColor: theme.float,
      alignItems: 'center',
      justifyContent: 'center',
    },
    introMic: { width: 36, height: 36, tintColor: theme.floatForeground },
    recordingRing: {
      width: 114,
      height: 114,
      marginVertical: -28,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 57,
      backgroundColor: theme.border,
    },
    recording: {
      flexDirection: 'row',
      gap: 4,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.float,
      width: 86,
      height: 86,
      borderRadius: 43,
    },
    waveBar: { width: 3, borderRadius: 2, backgroundColor: theme.floatForeground },
    gestureLabel: {
      fontWeight: '600',
      fontSize: 15,
      color: theme.foreground,
      lineHeight: 22,
      textAlign: 'center',
    },
    practice: { flex: 1, gap: 12 },
    practiceScrollView: { flex: 1 },
    practiceGuide: { gap: 19, paddingTop: 5, paddingBottom: 8 },
    practiceGrow: { flex: 1 },
    sampleLabel: { fontSize: 15, lineHeight: 22, color: theme.muted, marginBottom: 12 },
    practiceDescription: {
      fontSize: 18,
      fontWeight: '500',
      lineHeight: 28,
      color: theme.foreground,
    },
    voiceKeyGlyph: {
      width: 38,
      height: 23,
      borderRadius: 14,
      backgroundColor: theme.float,
      alignItems: 'center',
      justifyContent: 'center',
      transform: [{ translateY: 5 }],
    },
    writeKeyGlyph: { backgroundColor: theme.surface, width: 27, height: 27 },
    voiceKeyMic: { width: 16, height: 16, tintColor: theme.floatForeground },
    writeKeyIcon: { tintColor: theme.foreground },
    practiceCard: { paddingHorizontal: 17, paddingVertical: 14, gap: 10, borderRadius: 19 },
    practiceCardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    practiceCardIcon: { width: 22, height: 22, borderRadius: 5 },
    practiceCardName: { fontSize: 15, fontWeight: '600', color: theme.foreground },
    // Keep the input and app identity in a single surface, including when focus moves between steps.
    practiceInput: {
      backgroundColor: 'transparent',
      borderWidth: 0,
      outlineWidth: 0,
      borderRadius: 0,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      paddingBottom: 0,
      boxShadow: 'none',
      height: 'auto',
      minHeight: 46,
      fontSize: 16,
      lineHeight: 22,
      textAlignVertical: 'top',
    },
    practiceSuccess: {
      fontSize: 20,
      lineHeight: 28,
      color: theme.foreground,
      fontWeight: '600',
      marginTop: 5,
    },
    practiceSuccessPrefix: { color: theme.muted },
    practiceQuote: {
      fontSize: 18,
      lineHeight: 28,
      color: theme.muted,
      fontStyle: 'italic',
      borderLeftWidth: 3,
      borderLeftColor: theme.border,
      paddingLeft: 15,
    },
    practiceHeader: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 },
    practiceProgress: { flex: 1 },
    practiceAction: { minHeight: 44, minWidth: 68, paddingHorizontal: 12 },
  });
