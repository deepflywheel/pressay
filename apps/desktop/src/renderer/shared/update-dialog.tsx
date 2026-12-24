import { useEffect, type ReactNode } from 'react';

import { Button, ProgressBar, Spinner } from '@heroui/react';

import type { UpdateState } from '../../shared/desktop-status.js';

import { bridge, useBridgeState } from './bridge.js';
import { DownloadIcon, CircleCheckIcon, WarningIcon } from './icons.js';
import { Modal, ModalBody, ModalFooter } from './modal.js';
import { useDesktopLocalization } from './i18n.js';
import type { MessageKey } from '../../shared/i18n.js';

/**
 * Update pop-up.
 *
 * Five states are each described with a sentence and an action, without sharing a vague "Processing":
 * When the user clicks "Check Updates", all they want to know is "Should I do something?"
 * This answer depends entirely on which section of the code is currently being executed.
 *
 * "Restart" appears only after the download is complete—the update will interrupt the ongoing voice input.
 * The timing must be decided by the user, not automatically restarted in the background.
 *
 * Waiting for HeroUI official usage: Can't say how many independent waits remain (checking, installing)
 * Yes, `Spinner` uses a short status message; the download progress is displayed as a real percentage, making the progress bar measurable.
 */
interface UpdateView {
  readonly title: string;
  readonly body: string;
  /** null indicates no progress bar is displayed; -1 indicates independent waiting with no percentage available, which is now handled by the Spinner for the short status description. */
  readonly percent: number | null;
  readonly primary: {
    readonly label: string;
    readonly action: 'install' | 'retry' | 'close';
  } | null;
  readonly showCancel: boolean;
}

function describe(
  state: UpdateState,
  translate: (key: MessageKey, values?: Record<string, string | number>) => string,
): UpdateView {
  const latest = state.latestVersion ?? '';

  switch (state.status) {
    case 'downloaded':
      return {
        title: '更新已下载',
        body: '立即重启以体验最新功能和改进。',
        percent: null,
        primary: { label: '重启', action: 'install' },
        showCancel: false,
      };
    case 'installing':
      return {
        title: '正在安装更新',
        body: 'Pressay 即将关闭并自动重新打开。安装期间请勿手动启动应用。',
        percent: -1,
        primary: null,
        showCancel: false,
      };
    case 'available':
    case 'downloading':
      return {
        title: '有可用更新',
        body: translate('update.available', { latest, current: state.currentVersion }),
        percent: state.percent,
        primary: null,
        showCancel: true,
      };
    case 'up-to-date':
      return {
        title: '已是最新版本。',
        body: translate('update.latest', { current: state.currentVersion }),
        percent: null,
        primary: { label: '知道了', action: 'close' },
        showCancel: false,
      };
    case 'error':
      return {
        title: '无法检查更新',
        body: state.message ?? '检查更新失败，请稍后再试。',
        percent: null,
        primary: { label: '重试', action: 'retry' },
        showCancel: true,
      };
    default:
      return {
        title: '更新 Pressay',
        body: '正在检查更新…',
        percent: -1,
        primary: null,
        showCancel: true,
      };
  }
}

function updateIcon(status: UpdateState['status']) {
  switch (status) {
    case 'available':
    case 'downloading':
      return { glyph: <DownloadIcon size={20} />, status: 'neutral' } as const;
    case 'downloaded':
    case 'up-to-date':
      return { glyph: <CircleCheckIcon size={20} />, status: 'success' } as const;
    case 'error':
      return { glyph: <WarningIcon size={20} />, status: 'danger' } as const;
    default:
      return undefined;
  }
}

export function useUpdateState(): UpdateState {
  return useBridgeState<UpdateState>(
    (api) => api.updates.get(),
    (api, listener) => api.updates.onChanged(listener),
    { status: 'idle', currentVersion: '', latestVersion: null, percent: 0, message: null },
  );
}

export function ManualUpdateDialog({ onClose }: { onClose(): void }): ReactNode {
  const updates = useUpdateState();
  return <UpdateDialog open state={updates} onClose={onClose} />;
}

export function UpdateDialog({
  open,
  state,
  onClose,
}: {
  open: boolean;
  state: UpdateState;
  onClose: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  useEffect(() => {
    if (!open) return undefined;
    void bridge().updates.setDialogOpen(true);
    return () => {
      void bridge().updates.setDialogOpen(false);
    };
  }, [open]);
  const view = describe(state, t);
  const primary = view.primary;

  const run = (action: NonNullable<UpdateView['primary']>['action']): void => {
    if (action === 'install') {
      void bridge().updates.install();
      return;
    }
    if (action === 'retry') {
      void bridge().updates.check();
      return;
    }
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title={view.title} icon={updateIcon(state.status)}>
      <ModalBody className="text-sm leading-relaxed text-muted">
        {view.percent !== null && view.percent < 0 ? (
          <p data-testid="update-waiting" className="flex items-center gap-3">
            <Spinner size="sm" />
            <span>{view.body}</span>
          </p>
        ) : (
          <p>{view.body}</p>
        )}
        {view.percent !== null && view.percent >= 0 ? (
          <UpdateProgress label={view.title} percent={view.percent} />
        ) : null}
      </ModalBody>

      {view.showCancel || primary ? (
        <ModalFooter>
          {view.showCancel ? (
            <Button variant="tertiary" onPress={onClose}>
              取消
            </Button>
          ) : null}
          {primary ? (
            // Single Action Main Button Column (HeroUI Modal Single Action Format, hub "Window Skeleton").
            <Button fullWidth={!view.showCancel} onPress={() => run(primary.action)}>
              {primary.label}
            </Button>
          ) : null}
        </ModalFooter>
      ) : null}
    </Modal>
  );
}

/** Downloaded real percentage: HeroUI progress bar. */
function UpdateProgress({ label, percent }: { label: string; percent: number }): ReactNode {
  return (
    <ProgressBar aria-label={label} size="sm" value={percent} className="mt-4">
      <ProgressBar.Track>
        <ProgressBar.Fill />
      </ProgressBar.Track>
    </ProgressBar>
  );
}
