import { AccountCleanupNotice } from '../shared/account-cleanup-notice.js';
import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { HubNotificationProvider } from './notifications/in-app-notification-host.js';

import { Avatar, Separator } from '@heroui/react';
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

import {
  DictionaryIcon,
  GearIcon,
  HelpIcon,
  HistoryIcon,
  HomeIcon,
  UserIcon,
} from '../shared/icons.js';
import { DictionaryPage } from './pages/dictionary/dictionary-page.js';
import { HistoryPage } from './pages/history/history-page.js';
import { HomePage } from './pages/home-page.js';
import { AdmissionBlockedOverlay, useAdmission } from '../shared/admission-gate.js';
import { ManualUpdateDialog } from '../shared/update-dialog.js';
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

  useEffect(
    () =>
      bridge().windows.onHubRouteRequested((next) => {
        // The menu bar and tray still follow the old routing `/settings`. Here, it is translated as “Open settings window”.
        // Instead of disabling the navigation—after pressing ⌘ and closing it, the user remains on the same page as before.
        if (next === '/check-update') {
          setManualOpen(true);
          return;
        }
        if (next === '/settings' || next.startsWith('/settings/')) {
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
      }),
    [],
  );

  const admission = useAdmission();
  // Only macOS hides the native title bar. Traffic light icons are displayed on the page. The whitespace and drag handles at the top title bar are retained.
  // In Windows, the system title bar is used. The page starts below the title bar, and there is a blank space left after that.
  if (admission?.policy.status === 'unsupported')
    return (
      <>
        <AdmissionBlockedOverlay state={admission} />
        {manualOpen && <ManualUpdateDialog onClose={() => setManualOpen(false)} />}
      </>
    );
  const ownsTitleBar = bridge().app.getPlatform() === 'darwin';

  return (
    <div className="relative flex h-screen overflow-hidden bg-background">
      {/*
        Top drag band of 52px, covering all content.
        Do not use data-drag for sidebars and page headers: Those two areas are almost filled with buttons, and one will scroll with the content.
        When users try to drag a window, their hands often land in areas that are neither buttons nor the drag area.
        The fixed horizontal bar has no such issue—it is located where it should be, and remains in place forever.
        z-30 is lower than the set value of z-40: The window should not be draggable when it is open.
      */}
      {ownsTitleBar ? <div data-drag className="absolute inset-x-0 top-0 z-30 h-[52px]" /> : null}

      {/*
        The sidebar and main area are laid out on the background together, following the HeroUI Pro application template.
        Separated by a single thin separator line: Pro uses 8% black inner shadow; no text color values are specified here.
      */}
      <nav className="relative flex w-[202px] shrink-0 flex-col px-3 pb-4">
        {/* The text markers on both platforms are at the same horizontal level as the main window header: on macOS, the header starts 52px below the title bar, while on Windows, it starts above the window. */}
        <div
          className={`flex items-center gap-2 px-2 ${ownsTitleBar ? 'pt-[72px]' : 'pt-5'} text-foreground [&>[data-plan]]:ml-0!`}
        >
          <PressayWordmark showProfile={false} className="min-w-0 [&>svg]:min-w-0" />
          <SidebarPlanBadge />
        </div>

        <div className="flex flex-col gap-0.5 pt-7">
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
        <div className="mt-auto flex flex-col gap-3">
          <SidebarQuota />
          <Separator />
          <div className="flex flex-col gap-0.5">
            <SidebarAction label="账户" onClick={() => setSettingsSection('account')}>
              <SidebarAvatar />
            </SidebarAction>
            <SidebarAction label="设置" onClick={() => setSettingsSection('general')}>
              <GearIcon />
            </SidebarAction>
            {/* Help is concentrated in the setup help section: access to the guide and help center is available from one place. */}
            <SidebarAction label="帮助" onClick={() => setSettingsSection('help')}>
              <HelpIcon />
            </SidebarAction>
          </div>
        </div>

        <span className="absolute right-[18px] top-[19px] flex -translate-y-1/2">
          <RuntimeProfileBadge />
        </span>
      </nav>

      {/* The main area no longer includes large content cards: they scroll independently from below the title bar (macOS) or above the window (Windows), and each block is a default white card. */}
      <main
        data-testid="hub-main"
        className={`${ownsTitleBar ? 'mt-[52px]' : ''} min-w-0 flex-1 scrollbar-thin overflow-y-auto`}
      >
        <div className="px-4 empty:hidden">
          <AccountCleanupNotice />
        </div>
        {route === '/home' ? <HomePage /> : null}
        {route === '/history' ? <HistoryPage focusRecordingId={historyRecordingId} /> : null}
        {route === '/dictionary' ? <DictionaryPage /> : null}
      </main>

      <SettingsDialog
        section={settingsSection}
        onSectionChange={setSettingsSection}
        onOpenHistory={() => {
          setSettingsSection(null);
          setHistoryRecordingId(undefined);
          setRoute('/history');
        }}
        onClose={() => setSettingsSection(null)}
      />
      {manualOpen && <ManualUpdateDialog onClose={() => setManualOpen(false)} />}
      <ProductUpdateDialog open={productUpdateOpen} onClose={closeProductUpdate} />
    </div>
  );
}

/** Label even infrequently used entry points so users need not guess icons or hover over each one. */
function SidebarAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <NavButton label={label} current={false} onPress={onClick}>
      {children}
    </NavButton>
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

function SidebarAvatar() {
  const auth = useBridgeState<AuthState>(
    (api) => api.auth.getState(),
    (api, listener) => api.auth.onStateChanged(listener),
    { user: null, preferences: null, signedIn: false, quota: null, stats: null, entitlement: null },
  );
  return auth.signedIn && auth.avatarUri ? (
    <Avatar key={auth.user?.id} className="size-4">
      <Avatar.Image src={auth.avatarUri} alt="" />
      <Avatar.Fallback>
        <UserIcon />
      </Avatar.Fallback>
    </Avatar>
  ) : (
    <UserIcon />
  );
}
