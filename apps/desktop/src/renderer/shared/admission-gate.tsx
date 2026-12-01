import { useEffect, useState, type ReactNode } from 'react';

import { Button } from '@heroui/react';

import type { AdmissionState } from '../../shared/ipc-contract.js';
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
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-background">
      <div className="mx-6 max-w-[420px] text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('admission.blocked_title')}
        </h1>
        <p className="mt-3 text-sm text-muted">{t('admission.blocked_message')}</p>
        <div className="mt-6 flex justify-center gap-2">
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
