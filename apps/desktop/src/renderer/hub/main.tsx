import { listenForHubShortcuts } from './navigation-shortcuts.js';
import { AccountCleanupNotice } from '../shared/account-cleanup-notice.js';
import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { HubNotificationProvider } from './notifications/in-app-notification-host.js';

import { AccountMenu } from './account-menu.js';
import { RuntimeProfileBadge } from '@runtime-profile-ui';

import type { AuthState } from '../../shared/ipc-contract.js';
import { bridge, useBridgeState } from '../shared/bridge.js';
import { PressayWordmark } from '../shared/brand.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { runtimeProfileFromSearch } from '../../shared/runtime-profile.js';
import {
  LATEST_PRODUCT_UPDATE_REVISION,
  shouldTeachThreeModes,
} from '../../shared/product-update.js';
import '../shared/theme.css';
import { installEditableFocusProbe } from '../shared/editable-focus-probe.js';
import { followSystemColorScheme } from '../shared/color-scheme.js';

import { DictionaryIcon, HistoryIcon, HomeIcon } from '../shared/icons.js';
import { DictionaryPage } from './pages/dictionary/dictionary-page.js';
import { HistoryPage } from './pages/history/history-page.js';
import { HomePage } from './pages/home-page.js';
import { AdmissionBlockedOverlay, useAdmission } from '../shared/admission-gate.js';
import { ManualUpdateDialog, useUpdateState } from '../shared/update-dialog.js';
import { ProductUpdateDialog } from './product-update-dialog.js';
import { isSettingsSection, SettingsDialog, type SettingsSection } from './settings/dialog.js';
import { NavButton } from './nav-button.js';
import { SidebarPlanBadge, SidebarQuota } from './sidebar-quota.js';

/**
 * Main window.
 *
 * Only three pages. This is intentional: daily use of Pressay does not require opening this window at all.
 * It is useful only in the context of "seeing what I said" and "adding a word".
 * Set not to occupy navigation space, because changing a switch shouldn't be a one-time "move to another place" action.
 */
const NAV_ITEMS = [
  { route: '/home', label: '首页', icon: <HomeIcon /> },
  { route: '/history', label: '历史记录', icon: <HistoryIcon /> },
  { route: '/dictionary', label: '词典', icon: <DictionaryIcon /> },
] as const;

type Route = (typeof NAV_ITEMS)[number]['route'];

function App(): ReactNode {
  useDesktopLocalization();
  const updates = useUpdateState();
  const auth = useBridgeState<AuthState>(
    (api) => api.auth.getState(),
    (api, listener) => api.auth.onStateChanged(listener),
    { user: null, preferences: null, signedIn: false, quota: null, stats: null, entitlement: null },
  );
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [route, setRoute] = useState<Route>('/home');
  const [historyRecordingId, setHistoryRecordingId] = useState<string | undefined>();
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [productUpdateOpen, setProductUpdateOpen] = useState(false);

  useEffect(() => {
    const check = (): void => {
      void bridge().updates.checkSilently();
    };
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);

  useEffect(() => {
    if (runtimeProfileFromSearch(window.location.search) !== 'production') return undefined;
    let cancelled = false;
    void bridge()
      .settings.get()
      .then((settings) => {
        if (cancelled || !shouldTeachThreeModes(settings)) return;
        setProductUpdateOpen(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const closeProductUpdate = (): void => {
    setProductUpdateOpen(false);
    void bridge().settings.update({
      device: { lastSeenProductUpdateRevision: LATEST_PRODUCT_UPDATE_REVISION },
    });
  };

  useEffect(() => {
    const navigate = (next: string): void => {
      // The menu bar and tray still follow the old routing `/settings`. Here, it is translated as “Open settings window”.
      // Instead of disabling the navigation—after pressing ⌘ and closing it, the user remains on the same page as before.
      if (next === '/check-update') {
        setManualOpen(true);
        return;
      }
      if (next === '/settings' || next.startsWith('/settings/')) {
        setPrivacyOpen(false);
        const sub = next.slice('/settings/'.length);
        setSettingsSection(isSettingsSection(sub) ? sub : 'general');
        return;
      }
      const [path, query] = next.split('?');
      const requestedRecording =
        path === '/history' ? new URLSearchParams(query).get('recording') : null;
      setHistoryRecordingId(
        requestedRecording && /^[0-9a-f-]{36}$/i.test(requestedRecording)
          ? requestedRecording
          : undefined,
      );
      setRoute(NAV_ITEMS.find((item) => item.route === path)?.route ?? '/home');
    };
    const unsubscribe = bridge().windows.onHubRouteRequested(navigate);
    const stopShortcuts = listenForHubShortcuts(bridge().app.getPlatform(), navigate);
    return () => {
      unsubscribe();
      stopShortcuts();
    };
  }, []);

  const admission = useAdmission();
  if (admission?.policy.status === 'unsupported')
    return (
      <>
        <AdmissionBlockedOverlay state={admission} />
        {manualOpen && <ManualUpdateDialog onClose={() => setManualOpen(false)} />}
      </>
    );
  const ownsTitleBar = bridge().app.getPlatform() === 'darwin';

  return (
    <div className="relative flex h-screen overflow-hidden bg-surface">
      {ownsTitleBar ? <div data-drag className="absolute inset-x-0 top-0 z-30 h-8" /> : null}
      <nav className="relative my-2 ml-2 flex w-[202px] shrink-0 flex-col rounded-[19px] bg-background px-3">
        <div
          className={`flex items-center gap-3 px-3 ${ownsTitleBar ? 'pt-[52px]' : 'pt-6'} text-foreground`}
        >
          <PressayWordmark height={23} showProfile={false} className="min-w-0" />
          <SidebarPlanBadge auth={auth} />
        </div>
        <div className="flex flex-col gap-1 pt-6">
          {NAV_ITEMS.map((item) => (
            <NavButton
              key={item.route}
              label={item.label}
              current={route === item.route}
              onPress={() => setRoute(item.route)}
            >
              {item.icon}
            </NavButton>
          ))}
        </div>

        {/* The quota card and the low-frequency entrance both appear at the bottom: when there is no quota snapshot, the card does not appear at all, and the entrance still sticks to the bottom. */}
        <div className="mt-auto">
          <SidebarQuota auth={auth} />
          <AccountMenu
            updateReady={updates.status === 'downloaded'}
            key={auth.user?.id}
            auth={auth}
            onOpen={setSettingsSection}
          />
        </div>
        <span className={`absolute right-3 flex ${ownsTitleBar ? 'top-3' : 'bottom-16'}`}>
          <RuntimeProfileBadge />
        </span>
      </nav>

      <main
        data-testid="hub-main"
        className="flex min-w-0 flex-1 flex-col scrollbar-thin overflow-y-auto"
      >
        <div className="shrink-0 px-4 pt-9 empty:hidden">
          <AccountCleanupNotice />
        </div>
        {route === '/home' ? (
          <HomePage
            onOpenPrivacy={() => {
              setPrivacyOpen(true);
              setSettingsSection('general');
            }}
          />
        ) : null}
        {route === '/history' ? <HistoryPage focusRecordingId={historyRecordingId} /> : null}
        {route === '/dictionary' ? <DictionaryPage /> : null}
      </main>

      <SettingsDialog
        updates={updates}
        section={settingsSection}
        showPrivacy={privacyOpen}
        onSectionChange={(section) => {
          setPrivacyOpen(false);
          setSettingsSection(section);
        }}
        onOpenHistory={() => {
          setPrivacyOpen(false);
          setSettingsSection(null);
          setHistoryRecordingId(undefined);
          setRoute('/history');
        }}
        onClose={() => {
          setPrivacyOpen(false);
          setSettingsSection(null);
        }}
      />
      {manualOpen && <ManualUpdateDialog onClose={() => setManualOpen(false)} />}
      <ProductUpdateDialog open={productUpdateOpen} onClose={closeProductUpdate} />
    </div>
  );
}

installEditableFocusProbe();
followSystemColorScheme();
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <HubNotificationProvider>
      <App />
    </HubNotificationProvider>
  </StrictMode>,
);
