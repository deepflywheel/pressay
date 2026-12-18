import { useEffect, useState, type ReactNode } from 'react';

import { Button } from '@heroui/react';

import type { AdmissionState } from '../../shared/ipc-contract.js';
import { PressayWordmark } from './brand.js';
import { bridge } from './bridge.js';
import { useDesktopLocalization } from './i18n.js';
import { ManualUpdateDialog } from './update-dialog.js';

/**
 * Shared version access for desktop windows.
 *
 * `unsupported` is an unclosed full-screen block, but it retains two exits: trigger an update check, or open the website download page.
 * Block only the business UI, not the update service—restarts after the update is completed and the strategy is refreshed.
 * It is recommended to upgrade the notification presentation for update package readiness.
 */

export function useAdmission(): AdmissionState | null {
  const [state, setState] = useState<AdmissionState | null>(null);
  useEffect(() => {
    let cancelled = false;
    void bridge()
      .admission.get()
      .then((initial) => {
        if (!cancelled) setState(initial);
      });
    const unsubscribe = bridge().admission.onChanged(setState);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  return state;
}

export function StartupAdmissionGate({ children }: { children: ReactNode }): ReactNode {
  const admission = useAdmission();
  const [manualOpen, setManualOpen] = useState(false);
  useEffect(
    () =>
      bridge().windows.onHubRouteRequested((route) => {
        if (route === '/check-update') setManualOpen(true);
      }),
    [],
  );
  useEffect(() => {
    const check = () => {
      void bridge().updates.checkSilently();
    };
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  return (
    <>
      {admission?.policy.status === 'unsupported' ? (
        <AdmissionBlockedOverlay state={admission} />
      ) : (
        children
      )}
      {manualOpen && <ManualUpdateDialog onClose={() => setManualOpen(false)} />}
    </>
  );
}

export function AdmissionBlockedOverlay({ state }: { state: AdmissionState }): ReactNode {
  const { t } = useDesktopLocalization();
  const [open, setOpen] = useState(false);
  if (state.policy.status !== 'unsupported') return null;
  return (
    <div className="absolute inset-0 z-50 isolate flex flex-col items-center justify-center-safe overflow-auto bg-surface py-12">
      <div data-drag className="absolute inset-x-0 top-0 h-10" />
      <div
        aria-hidden
        className="pressay-ridge pointer-events-none absolute inset-0 -z-10 mask-t-from-0% mask-t-to-70% opacity-55 dark:opacity-30"
      />
      <div className="mx-6 max-w-[440px] text-center">
        <PressayWordmark height={35} className="mx-auto mb-12 text-foreground" />
        <h1 className="text-3xl font-semibold tracking-tight text-foreground">
          {t('admission.blocked_title')}
        </h1>
        <p className="mt-4 text-base leading-7 text-muted">{t('admission.blocked_message')}</p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button onPress={() => setOpen(true)}>{t('admission.blocked_update')}</Button>
          <Button
            variant="ghost"
            onPress={() => void bridge().app.openExternal(state.policy.downloadUrl)}
          >
            {t('admission.blocked_download')}
          </Button>
        </div>
      </div>
      {open && <ManualUpdateDialog onClose={() => setOpen(false)} />}
    </div>
  );
}
