import { useEffect, useState, type ReactNode } from 'react';

import { Alert, Button } from '@heroui/react';

import type { LocalCleanupStatus } from '../../shared/ipc-contract.js';

import { bridge } from './bridge.js';
import { useDesktopLocalization } from './i18n.js';

export function AccountCleanupNotice(): ReactNode {
  const { t } = useDesktopLocalization();
  const [status, setStatus] = useState<LocalCleanupStatus>('clear');
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    const auth = bridge().auth;
    let current = true;
    const unsubscribe = auth.onLocalCleanupChanged?.((next) => {
      current = false;
      setStatus(next);
    });
    void auth
      .getLocalCleanup?.()
      .then((next) => {
        if (current) setStatus(next);
      })
      .catch(() => undefined);
    return () => {
      current = false;
      unsubscribe?.();
    };
  }, []);

  if (status === 'clear') return null;
  async function retry() {
    setRetrying(true);
    try {
      setStatus(await bridge().auth.retryLocalCleanup());
    } finally {
      setRetrying(false);
    }
  }

  return (
    <Alert role="alert" status="warning" className="my-3 text-left">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>
          {t(
            status === 'pending' ? 'auth.local_cleanup_pending' : 'auth.local_cleanup_unavailable',
          )}
        </Alert.Title>
        <Button
          size="sm"
          variant="tertiary"
          isPending={retrying}
          onPress={() => void retry().catch(() => undefined)}
        >
          {t('auth.retry_local_cleanup')}
        </Button>
      </Alert.Content>
    </Alert>
  );
}
