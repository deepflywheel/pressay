import '../global.css';

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AppState,
  Linking,
  Platform,
  StatusBar,
  StyleSheet,
  useColorScheme,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Dialog, HeroUINativeProvider, PressableFeedback } from 'heroui-native';

import { AboutScreen } from './features/settings/AboutScreen';
import { AccountScreen, type DetailPage } from './features/account/AccountScreen';
import { AccountSettingsScreen } from './features/account/AccountSettingsScreen';
import { AuthScreen } from './features/account/AuthScreen';
import { DictionaryScreen } from './features/dictionary/DictionaryScreen';
import { HistoryScreen } from './features/history/HistoryScreen';
import { HomeScreen } from './features/home/HomeScreen';
import { KeyboardHandoffScreen } from './features/onboarding/KeyboardHandoffScreen';
import { KeyboardReturnScreen } from './features/onboarding/KeyboardReturnScreen';
import { KeyboardsScreen } from './features/settings/KeyboardsScreen';
import { OnboardingScreen } from './features/onboarding/OnboardingScreen';
import { PrivacyConsentScreen } from './features/account/PrivacyConsentScreen';
import { NetworkPage } from './features/onboarding/PermissionPages';
import { PurchasesScreen } from './features/purchases/PurchasesScreen';
import { TranslationLanguagesScreen } from './features/settings/TranslationLanguagesScreen';
import { SettingsScreen } from './features/settings/SettingsScreen';
import { Icon } from '../ui/Icon';
import { AlertHost, showAlert } from '../ui/AlertDialog';
import { ToastHost } from '../ui/Toast';
import { useOpenSettingsWithGuide } from '../ui/permission-guide/open-settings';
import { BrandMark, Button, Heading, Screen } from '../ui/primitives';
import { Text, translate, useLocale } from '../ui/i18n';
import { showUpdateCheckFailure } from '../ui/check-for-mobile-update';
import { useTheme, type Theme } from '../ui/theme';
import { consentGiven } from '../domain/consent';
import { selectPreferences } from '../domain/mobile-state';
import {
  NETWORK_ACCESS_PENDING_RETRIES,
  NETWORK_ACCESS_PENDING_RETRY_MS,
  NETWORK_ACCESS_PROVISIONAL_MS,
  NETWORK_ACCESS_RECHECK_MS,
  networkAccessBlocked,
  wirelessDataSuspect,
  type NetworkProbe,
} from '../domain/network-access';
import {
  mobilePolicy,
  mobileDownloadUrl,
  openMobileUpdate,
  checkMobileActivation,
  probeNetworkAccess,
} from '../services/api-client';
import { mobileRuntime } from '../native/mobile-runtime';
import { NoResponseError } from '../services/api-error';
import { AppProvider, useApp } from './AppProvider';

type Tab = 'home' | 'history' | 'dictionary' | 'account';

function AccountCleanupNotice(): React.JSX.Element | null {
  const { localCleanupStatus, retryLocalCleanup } = useApp();
  const theme = useTheme();
  const [retrying, setRetrying] = useState(false);

  if (localCleanupStatus === 'clear') return null;
  async function retry() {
    setRetrying(true);
    try {
      await retryLocalCleanup();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <SafeAreaView
      edges={['bottom']}
      style={[
        cleanupNoticeStyle,
        { backgroundColor: theme.background, borderTopColor: theme.border },
      ]}
    >
      <Text accessibilityRole="alert">
        {localCleanupStatus === 'pending'
          ? 'mobile.auth.local_cleanup_pending'
          : 'mobile.auth.local_cleanup_unavailable'}
      </Text>
      <Button
        label="mobile.auth.retry_local_cleanup"
        loading={retrying}
        onPress={() => void retry()}
        variant="tertiary"
      />
    </SafeAreaView>
  );
}

const cleanupNoticeStyle = {
  borderTopWidth: StyleSheet.hairlineWidth,
  gap: 4,
  paddingHorizontal: 16,
  paddingTop: 8,
};

export default function App(): React.JSX.Element {
  const scheme = useColorScheme();
  const theme = useTheme();
  // HeroUI Native requires that the gesture root view and the security area context wrap the entire app (tips, menus, and bottom panels are arranged according to the security area).
  // The theme is followed by the Uniwind system appearance. Tips and dialog boxes are hosted at the root, appearing above any page and panel.
  return (
    <GestureHandlerRootView style={rootStyle}>
      <SafeAreaProvider>
        {/* The app context (interface language, etc.) must be encapsulated within the HeroUI outer layer: The pop-up layer of HeroUI is rendered within its own host through Portal.
            If the host is outside of AppProvider, the text in panels, menus, and dialog boxes will not be translated into the interface language and will remain in English. */}
        <AppProvider>
          <HeroUINativeProvider>
            <StatusBar
              barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'}
              backgroundColor={theme.background}
            />
            <AppRouter />
            <AccountCleanupNotice />
            <ToastHost />
            <AlertHost />
          </HeroUINativeProvider>
        </AppProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const rootStyle = { flex: 1 };

/**
 * Network Permission Gate: On the national iPhone, this is true when the user turns off "Wireless Data" on Pressay.
 * The system's permission readings are only suspicions; always use a real request to settle the case. Review regularly when stopping, and only check again when returning to the foreground.
 */
/** Maximum waiting time for account preference after login: Local cache usually returns results within a few dozen milliseconds, and the response time is at most this long. */
const PREFERENCES_WAIT_MS = 3_000;

function useNetworkAccessBlocked(): boolean {
  const [blocked, setBlocked] = useState(false);
  const blockedRef = useRef(false);
  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    let cancelled = false;
    let checking = false;
    let pendingReads = 0;
    let pendingRetry: ReturnType<typeof setTimeout> | undefined;
    const settle = (next: boolean) => {
      if (cancelled) return;
      blockedRef.current = next;
      setBlocked(next);
    };
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const info = await mobileRuntime.getPlatformInfo();
        if (info.wirelessData === 'pending') {
          // During the initial few milliseconds of cold start, the system has not yet provided any readings. No conclusions should be drawn, and the current state should remain unchanged. We will continue to collect data later. (Especially when the host app is launched via the keyboard, it’s important not to cause any interruptions on this page.)
          if (pendingReads < NETWORK_ACCESS_PENDING_RETRIES) {
            pendingReads += 1;
            clearTimeout(pendingRetry);
            pendingRetry = setTimeout(() => void check(), NETWORK_ACCESS_PENDING_RETRY_MS);
          }
          return;
        }
        pendingReads = 0;
        if (!wirelessDataSuspect(info.wirelessData)) {
          settle(false);
          return;
        }
        // When the system clearly reports an unknown status (with a query box displayed), the request may remain pending. If there is no response, it will be processed immediately; if a response is received, the request will be allowed to proceed.
        const provisional =
          info.wirelessData === 'unknown'
            ? setTimeout(() => settle(true), NETWORK_ACCESS_PROVISIONAL_MS)
            : undefined;
        const probe: NetworkProbe = await probeNetworkAccess()
          .then(
            () => 'reachable' as const,
            (error) => (error instanceof NoResponseError ? 'no-response' : 'reachable'),
          )
          .finally(() => clearTimeout(provisional));
        settle(networkAccessBlocked(info.wirelessData, probe));
      } catch {
        // If platform information cannot be read, do not change the conclusion: It is better to miss fewer people than to exclude those who can be useful.
      } finally {
        checking = false;
      }
    };
    void check();
    // The system's inquiry box will return to active if it is turned off or returned to "Settings". The system's permission callback is slightly later, checking again after a pause.
    let followUp: ReturnType<typeof setTimeout> | undefined;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      void check();
      clearTimeout(followUp);
      followUp = setTimeout(() => void check(), 1_000);
    });
    const timer = setInterval(() => {
      if (blockedRef.current && AppState.currentState === 'active') void check();
    }, NETWORK_ACCESS_RECHECK_MS);
    return () => {
      cancelled = true;
      subscription.remove();
      clearInterval(timer);
      clearTimeout(followUp);
      clearTimeout(pendingRetry);
    };
  }, []);
  return blocked;
}

function AppRouter(): React.JSX.Element {
  const { state, ready, keyboardVoiceSession } = useApp();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const admission = useSyncExternalStore(mobilePolicy.subscribe, mobilePolicy.snapshot);
  const locale = useLocale();
  const updateGuide = updateChannelHint(Platform.OS, mobileRuntime.clientIdentity?.clientKind);
  const updateUrl = admission.policy?.downloadUrl ?? mobileDownloadUrl;
  const [rechecking, setRechecking] = useState(false);
  const recheck = async () => {
    if (rechecking) return;
    setRechecking(true);
    try {
      const policy = await mobilePolicy.check('manual');
      if (!policy) showUpdateCheckFailure(locale, recheck);
      else if (policy.status === 'unsupported')
        showAlert(
          translate(locale, 'mobile.update.required_title'),
          translate(locale, updateGuide),
        );
    } catch {
      showUpdateCheckFailure(locale, recheck);
    } finally {
      setRechecking(false);
    }
  };
  const openUpdate = () => {
    void openMobileUpdate(updateUrl).catch(() => showAlert(translate(locale, '请稍后重试')));
  };
  useEffect(() => {
    checkMobileActivation();
    const removeRejection = mobileRuntime.onKeyboardVersionRejected?.(checkMobileActivation);
    let previous = AppState.currentState;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && previous !== 'active') checkMobileActivation();
      previous = next;
    });
    return () => {
      subscription.remove();
      removeRejection?.();
    };
  }, []);
  const networkBlocked = useNetworkAccessBlocked();
  // Even if the text is difficult to read (new login interrupted by network issues), it cannot stay on the brand page forever: once enough time has passed, just follow the default settings and proceed to the boot screen.
  const [preferencesWaitOver, setPreferencesWaitOver] = useState(false);
  useEffect(() => {
    setPreferencesWaitOver(false);
    if (!state.ownerId || state.preferencesKnown) return undefined;
    const timer = setTimeout(() => setPreferencesWaitOver(true), PREFERENCES_WAIT_MS);
    return () => clearTimeout(timer);
  }, [state.ownerId, state.preferencesKnown]);
  const preferencesSettled = state.preferencesKnown || preferencesWaitOver;
  const openSettingsWithGuide = useOpenSettingsWithGuide();
  const [tab, setTab] = useState<Tab>('home');
  const [detail, setDetail] = useState<DetailPage | 'purchases' | null>(null);
  const [settingsPage, setSettingsPage] = useState<'root' | 'keyboards' | 'translation'>('root');

  // The keyboard extension does not support adding or removing sorting. The addition of the switch bar is directly accessible through this deep link to the keyboard page.
  // Cold start occurs only in getInitialURL, while hot start occurs only in the url event. Both need to be processed.
  useEffect(() => {
    const route = (url: string | null) => {
      if (url === 'pressay://purchases') {
        setDetail('purchases');
        return;
      }
      if (url === 'pressay://translation') setSettingsPage('translation');
      else if (url?.startsWith('pressay://keyboards')) setSettingsPage('keyboards');
      else return;
      setDetail('settings');
    };
    void Linking.getInitialURL().then(route);
    const subscription = Linking.addEventListener('url', (event) => route(event.url));
    return () => subscription.remove();
  }, []);

  const closeDetail = () => {
    setDetail(null);
    setSettingsPage('root');
  };

  // Pages belong to the signed-in account: once it signs out, the next one starts on Home, not on the subpage the
  // last one left from (QA F-11: account B landed on A's account settings after onboarding). The first account
  // loaded at launch is not a change, so a deep link opened on a cold start keeps its page.
  const pageOwner = useRef(state.ownerId);
  useEffect(() => {
    const previous = pageOwner.current;
    pageOwner.current = state.ownerId;
    if (previous === null || previous === state.ownerId) return;
    setTab('home');
    setDetail(null);
    setSettingsPage('root');
  }, [state.ownerId]);

  // Network connectivity is more important than any business interface, even before logging in: Without internet access, logging in, guidance, and oral instructions are all impossible.
  if (networkBlocked) {
    return (
      <Screen>
        <View style={styles.networkPage}>
          <NetworkPage onPress={() => openSettingsWithGuide('network')} />
        </View>
      </Screen>
    );
  }
  if (admission.blocked) {
    return (
      <Screen backdrop>
        <View style={styles.update}>
          <BrandMark size={54} />
          <Heading align="center" style={styles.blockedTitle} type="h3">
            mobile.update.required_title
          </Heading>
          <Text style={styles.blockedMessage}>
            {translate(locale, 'mobile.update.required_body')}
            {'\n'}
            {translate(locale, updateGuide)}
          </Text>
          <Button label="mobile.update.action" onPress={openUpdate} style={styles.blockedButton} />
          <Button
            label="mobile.update.recheck"
            loading={rechecking}
            onPress={() => void recheck()}
            variant="ghost"
          />
        </View>
      </Screen>
    );
  }
  if (!ready) return <KeyboardHandoffScreen />;
  return (
    <>
      {currentPage()}
      {admission.policy?.status === 'deprecated' && admission.dismissedAt === null ? (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open) mobilePolicy.dismiss();
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay isCloseOnPress={false} />
            <Dialog.Content isSwipeable={false}>
              <Dialog.Title>{translate(locale, 'mobile.update.recommended')}</Dialog.Title>
              <Dialog.Description style={styles.updateHint}>
                {translate(locale, updateGuide)}
              </Dialog.Description>
              <Button label="mobile.update.action" onPress={openUpdate} />
              <Button
                label="mobile.update.later"
                onPress={() => mobilePolicy.dismiss()}
                variant="tertiary"
                style={styles.laterButton}
              />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog>
      ) : null}
    </>
  );

  function currentPage(): React.JSX.Element {
    if (!state.auth) return <AuthScreen />;
    // Agreement page is the pre-login page, not part of the onboarding process: Since this account has never agreed to this device before, it will be agreed to first.
    if (!consentGiven(state.device, state.ownerId)) return <PrivacyConsentScreen />;
    // I don't know if the onboarding is complete when the account preferences haven't been read yet (cold start: account.json is loading, the receipt hasn't arrived yet).
    // At this point, if you set the default value to "Uncompleted", the guide will be displayed. Those who have completed the guide will see a brief flash on the guide page, and the device progress will be automatically advanced.
    if (!preferencesSettled) return <KeyboardHandoffScreen />;
    // The completion of the guidance is recorded on the account by platform (for servers, it is returned by the requesting platform; for the same platform across devices, it is only recorded once); the guidance progress is retained on the device.
    if (!selectPreferences(state).onboardingCompleted) {
      // Adding an entry for switching the guide midpoint keyboard strip: The keyboard cover is placed over the guide, and returning to the guide will take you back to the guide.
      if (detail === 'settings' && settingsPage === 'translation')
        return <TranslationLanguagesScreen onBack={closeDetail} />;
      if (detail === 'settings' && settingsPage === 'keyboards')
        return <KeyboardsScreen onBack={closeDetail} />;
      return <OnboardingScreen />;
    }
    // The keyboard jumps forward only to show the brand page, and it doesn't jump back until it slides back to the boot screen; both are removed after the host app goes to the background.
    if (keyboardVoiceSession && keyboardVoiceSession.handoff !== 'returned') {
      return keyboardVoiceSession.handoff === 'guide' ? (
        <KeyboardReturnScreen session={keyboardVoiceSession} />
      ) : (
        <KeyboardHandoffScreen />
      );
    }

    if (detail === 'practice') return <OnboardingScreen key={state.ownerId} onExit={closeDetail} />;
    if (detail === 'settings')
      return (
        <SettingsScreen
          initialPage={settingsPage}
          onBack={closeDetail}
          onOpenHistory={() => {
            closeDetail();
            setTab('history');
          }}
        />
      );
    if (detail === 'about') return <AboutScreen onBack={closeDetail} />;
    if (detail === 'account-settings') return <AccountSettingsScreen onBack={closeDetail} />;
    if (detail === 'purchases')
      return (
        <PurchasesScreen onBack={closeDetail} onOpenAccount={() => setDetail('account-settings')} />
      );

    return (
      <View style={styles.app}>
        <View style={styles.page}>
          {tab === 'home' ? <HomeScreen onUpgrade={() => setDetail('purchases')} /> : null}
          {tab === 'history' ? <HistoryScreen /> : null}
          {tab === 'dictionary' ? <DictionaryScreen /> : null}
          {tab === 'account' ? <AccountScreen open={setDetail} /> : null}
        </View>
        <SafeAreaView edges={['bottom']} style={styles.tabSafe}>
          <View style={styles.tabs}>
            <TabButton
              icon="home"
              label="首页"
              onPress={() => setTab('home')}
              selected={tab === 'home'}
            />
            <TabButton
              icon="history"
              label="历史记录"
              onPress={() => setTab('history')}
              selected={tab === 'history'}
            />
            <TabButton
              icon="dictionary"
              label="词典"
              onPress={() => setTab('dictionary')}
              selected={tab === 'dictionary'}
            />
            <TabButton
              icon="user"
              label="账户"
              onPress={() => setTab('account')}
              selected={tab === 'account'}
            />
          </View>
        </SafeAreaView>
      </View>
    );
  }
}

export function updateChannelHint(platform: string, client?: string) {
  if (platform === 'ios') return 'mobile.update.apple';
  if (platform === 'harmony' || client === 'pressay-harmony') return 'mobile.update.website';
  return client === 'pressay-android-play' ? 'mobile.update.play' : 'mobile.update.direct';
}

/**
 * Bottom bar: HeroUI Native does not have a bottom navigation component. Each entry is a HeroUI PressableFeedback (zooming feedback when pressed).
 * The icon is identical to the desktop sidebar. The "Current Location" is set to neutral: foreground color plus selected text weight.
 * Icon version with 2 stroke effects, name set to 600, no weak color selected; no emphasized blue (color「Emphasized Blue», same as HeroUI Pro sidebar).
 */
function TabButton({
  icon,
  label,
  selected,
  onPress,
}: {
  icon: 'home' | 'history' | 'dictionary' | 'user';
  label: string;
  selected: boolean;
  onPress(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <PressableFeedback
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={styles.tab}
    >
      <Icon
        color={selected ? theme.foreground : theme.muted}
        name={selected ? `${icon}-active` : icon}
        size={25}
      />
      <Text style={[styles.tabLabel, selected && styles.tabSelected]}>{label}</Text>
    </PressableFeedback>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    networkPage: { flex: 1, paddingTop: 8 },
    updateHint: { marginTop: 8, marginBottom: 24 },
    laterButton: { marginTop: 8 },
    update: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingBottom: 68, gap: 6 },
    blockedTitle: { marginTop: 24 },
    blockedMessage: {
      marginTop: 12,
      marginHorizontal: 32,
      fontSize: 14,
      lineHeight: 20,
      textAlign: 'center',
      color: theme.muted,
    },
    blockedButton: { marginTop: 24, alignSelf: 'stretch', marginHorizontal: 6 },
    app: { flex: 1, backgroundColor: theme.background },
    page: { flex: 1 },
    tabSafe: { backgroundColor: theme.surface },
    tabs: {
      minHeight: 62,
      paddingVertical: 7,
      flexDirection: 'row',
      backgroundColor: theme.surface,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.border,
    },
    tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4 },
    tabLabel: { fontSize: 12, color: theme.muted, fontWeight: '500' },
    tabSelected: { color: theme.foreground, fontWeight: '600' },
  });
