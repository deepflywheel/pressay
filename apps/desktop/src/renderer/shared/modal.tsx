import type { ReactNode } from 'react';

import { AlertDialog, Modal as HeroModal } from '@heroui/react';

import { bridge } from './bridge.js';

/**
 * Edge margin of the pop-up viewport.
 *
 * In macOS, borderless windows place the traffic light at the top of the renderer: 52px is the drag area for the title bar.
 * Leave another 12px so that the pop-up won't be too close to the system controls. The native title bar in Windows doesn't occupy the renderer.
 * Therefore, maintain a 24px symmetric margin. All desktop pop-ups share this margin, and they cannot have separate margin values.
 */
export function modalViewportPadding(): string {
  return bridge().app.getPlatform() === 'darwin' ? 'px-6 pt-16 pb-6' : 'p-6';
}

/**
 * Public properties of the pop-up mask.
 *
 * The mask covers the entire window, pressing on top of the Hub and dragging over it. However, the drag area in Electron does not follow the stacking order.
 * Do not explicitly mark 'no-drag'; when the pointer is over the mask, the window will be dragged instead of closing the pop-up.
 */
export const MODAL_BACKDROP_PROPS = { 'data-no-drag': true } as const;

/** HeroUI `Modal`'s size options are: sm 384, md 448, lg 512. No additional pixel widths are provided. */
export type ModalSize = 'sm' | 'md' | 'lg';

/**
 * In-place Modal: HeroUI `Modal`. Focus selection, Escape and point mask disabling, stacking and focus restoration are all handled by React Aria.
 *
 * The reason for existence is mental cost: clicking "Change a Microphone" in the guide process. If you send people into the full settings window...
 * Users must first understand "where I am now, how to get back, and whether the progress remains after returning" -
 * And he originally just wanted to switch to a different device and continue. Any operation where "just adjusting one parameter allows continuation"
 * All issues should be resolved in situ without interrupting the context.
 *
 * When opened, the focus is on the dialog box itself; to make a certain control take the focus first, write `autoFocus` on it.
 */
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
  /**
   * Status icon above the form window title (HeroUI Modal「With Form」，hub「Window Skeleton」):
   * Form takes `accent` soft background, destructive form takes `danger` soft background; no read-only or selection-related pop-ups.
   */
  icon?: { readonly glyph: ReactNode; readonly status: 'accent' | 'danger' };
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
                className={
                  icon.status === 'danger'
                    ? 'bg-danger-soft text-danger-soft-foreground'
                    : 'bg-accent-soft text-accent-soft-foreground'
                }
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

/**
 * Confirmation required: HeroUI `AlertDialog`.
 *
 * Role retained `dialog`: All pop-ups on the desktop use the same positioning anchor point (both unit tests and E2E tests find it using role=dialog).
 * The destructiveness is handled by wording, the `danger` button and icon, not by changing roles. Closing in the upper right corner, Escape, and point masks all equal canceling.
 * Width is 400px, similar to the official example of HeroUI AlertDialog; the color of the status icon and confirmation button is determined by the caller.
 * "Terminate the removal of danger, non-termination of departure accent and primary are provided."
 */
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
