import type { ReactNode } from 'react';

import { Button } from '@heroui/react';

import { ConfirmModal } from '../../../shared/modal.js';

/**
 * Confirmation box for destructive operations: HeroUI `AlertDialog`.
 *
 * The reason for existence is that `window.confirm` will block the rendering process and pop up a system-level dialog box:
 * In the borderless window, it looks like a warning from another application, and the user's first reaction is to see it.
 * "Who is asking me?" instead of "What did I just click on?"
 *
 * The focus is on "Cancel": The cost of confirmation is irreversible, and one should not press Enter casually.
 */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel = '取消',
  destructive = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}): ReactNode {
  return (
    <ConfirmModal
      open={open}
      title={title}
      body={body}
      icon={destructive ? { status: 'danger' } : undefined}
      onClose={onClose}
    >
      <Button autoFocus variant="tertiary" onPress={onClose}>
        {cancelLabel}
      </Button>
      <Button
        variant={destructive ? 'danger' : 'primary'}
        onPress={() => {
          onConfirm();
          onClose();
        }}
      >
        {confirmLabel}
      </Button>
    </ConfirmModal>
  );
}
