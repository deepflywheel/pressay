import type { ReactNode } from 'react';

import { AlertDialog, Modal as HeroModal } from '@heroui/react';

import { bridge } from './bridge.js';

/** Reserve extra space above macOS dialogs for the native window controls. */
export function modalViewportPadding(): string {
  return bridge().app.getPlatform() === 'darwin' ? 'px-6 pt-16 pb-6' : 'p-6';
}

/** Electron drag regions ignore stacking order. Keep the entire backdrop clickable. */
export const MODAL_BACKDROP_PROPS = { 'data-no-drag': true } as const;

/** HeroUI `Modal`'s size options are: sm 384, md 448, lg 512. No additional pixel widths are provided. */
export type ModalSize = 'sm' | 'md' | 'lg';

const statusColors = {
  neutral: 'bg-background text-foreground',
  accent: 'bg-accent-soft text-accent-soft-foreground',
  danger: 'bg-danger-soft text-danger-soft-foreground',
  success: 'bg-success-soft text-success-soft-foreground',
} as const;

/** React Aria manages focus, Escape and nested overlays. Use autoFocus to select the initial field. */
export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  size = 'md',
  isDismissable = true,
  testId,
  icon,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  size?: ModalSize;
  /** During writing, no mask or Escape is allowed to remove it: the caller shall turn it off when busy. */
  isDismissable?: boolean;
  testId?: string;
  icon?: { readonly glyph: ReactNode; readonly status: keyof typeof statusColors };
}): ReactNode {
  return (
    <HeroModal.Backdrop
      {...MODAL_BACKDROP_PROPS}
      isOpen={open}
      isDismissable={isDismissable}
      isKeyboardDismissDisabled={!isDismissable}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <HeroModal.Container placement="center" size={size} className={modalViewportPadding()}>
        <HeroModal.Dialog data-testid={testId}>
          {/* The close button in the upper right corner cancels the operation; it does not allow undoing the action. The button becomes ineffective when the write or delete request is in progress, along with the Esc and dot mask keys. */}
          <HeroModal.CloseTrigger aria-label="关闭" isDisabled={!isDismissable} />
          {/* Title: HeroUI Popup Default 16/500; only a close button is provided on the right side. */}
          <HeroModal.Header>
            {icon ? (
              <HeroModal.Icon
                data-status={icon.status}
                className={`size-10 rounded-xl ${statusColors[icon.status]}`}
              >
                {icon.glyph}
              </HeroModal.Icon>
            ) : null}
            <HeroModal.Heading level={2} className="pr-8">
              {title}
            </HeroModal.Heading>
            {description ? (
              <p className="-mt-1 text-sm leading-relaxed text-muted">{description}</p>
            ) : null}
          </HeroModal.Header>
          {children}
        </HeroModal.Dialog>
      </HeroModal.Container>
    </HeroModal.Backdrop>
  );
}

/** Popup text: HeroUI defaults to internal scrolling. */
export const ModalBody = HeroModal.Body;
/** Pop-up action row: HeroUI defaults to right-alignment, button spacing of 8px. */
export const ModalFooter = HeroModal.Footer;

/** Confirmation dialogs retain the same accessible role as the other desktop overlays. */
export function ConfirmModal({
  open,
  title,
  body,
  icon,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  icon?: { status: 'danger' | 'warning' | 'accent' | 'default' };
  onClose: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <AlertDialog.Backdrop
      {...MODAL_BACKDROP_PROPS}
      isOpen={open}
      isDismissable
      isKeyboardDismissDisabled={false}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialog.Container placement="center" className={modalViewportPadding()}>
        <AlertDialog.Dialog role="dialog" className="sm:max-w-[400px]">
          {/* In the top-right corner, there is a button to close the HeroUI AlertDialog. This action effectively cancels the operation, but the focus will still remain on the “Cancel” button at the bottom. */}
          <AlertDialog.CloseTrigger aria-label="关闭" />
          <AlertDialog.Header>
            {icon ? <AlertDialog.Icon status={icon.status} /> : null}
            <AlertDialog.Heading level={2}>{title}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>{body}</AlertDialog.Body>
          <AlertDialog.Footer>{children}</AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}
