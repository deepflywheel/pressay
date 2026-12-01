import type { ReactNode } from 'react';

import { Button } from '@heroui/react';

import { bridge } from '../../shared/bridge.js';
import { ConfirmModal } from '../../shared/modal.js';

/**
 * Exit confirmation: HeroUI `AlertDialog`, following the official "Sign out" example——
 * Non-destroyed departure with `accent` status icon and `primary` confirmation, cancellation is `tertiary`.
 * The focus is on "Cancel": exiting will interrupt the ongoing narration and clear the local session. Entering the command should not be done by accident.
 */
export function SignOutDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): ReactNode {
  return (
    <ConfirmModal
      open={open}
      title="要退出 Pressay 吗？"
      body="你可以随时重新登录。"
      icon={{ status: 'accent' }}
      onClose={onClose}
    >
      <Button autoFocus variant="tertiary" onPress={onClose}>
        取消
      </Button>
      <Button
        onPress={() => {
          onClose();
          void bridge().auth.signOut();
        }}
      >
        退出登录
      </Button>
    </ConfirmModal>
  );
}
