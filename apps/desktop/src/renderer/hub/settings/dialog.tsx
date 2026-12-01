import { useEffect, useRef, useState, type ReactNode } from 'react';

import { CloseButton, Modal } from '@heroui/react';

import { MODAL_BACKDROP_PROPS, modalViewportPadding } from '../../shared/modal.js';
import { NavButton } from '../nav-button.js';
import { GearIcon, HelpIcon, InfoIcon, UserIcon } from '../../shared/icons.js';

import { AboutPane } from './about-pane.js';
import { AccountPane } from './account-pane.js';
import { GeneralPane } from './general-pane.js';
import { HelpPane } from './help-pane.js';

/**
 * Set pop-up window.
 *
 * The setting is not the fifth "place", but a layer that can be opened and closed on the spot at any time, returning to its original position.
 * If the navigation page is created, the option "I just want to turn off the notification sound" will trigger a jump out of the current context.
 * After turning it off, you have to find your way back on your own.
 *
 * Four partitions are opened in the pop-up: there were two links in the navigation that were used to navigate to the browser.
 * Click to pop up a window, but the person is already in the browser—two different destinations in the same column. Users can only distinguish them by the small arrow at the end of the line.
 * The Help Center and version description are now integrated into the Help section, appearing under a unified link row.
 */
export type SettingsSection = 'account' | 'general' | 'about' | 'help';

export function isSettingsSection(value: string): value is SettingsSection {
  return SECTIONS.some((item) => item.key === value);
}

const SECTIONS: readonly {
  readonly key: SettingsSection;
  readonly label: string;
  readonly icon: ReactNode;
}[] = [
  { key: 'account', label: '账户', icon: <UserIcon /> },
  { key: 'general', label: '设置', icon: <GearIcon /> },
  { key: 'about', label: '关于', icon: <InfoIcon /> },
  { key: 'help', label: '帮助', icon: <HelpIcon /> },
];

export function SettingsDialog({
  section,
  onSectionChange,
  onOpenHistory,
  onClose,
}: {
  /** null indicates closure. */
  section: SettingsSection | null;
  onSectionChange: (section: SettingsSection) => void;
  onOpenHistory: () => void;
  onClose: () => void;
}): ReactNode {
  const scrollRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  // When closing the window, the exit animation of HeroUI must still play: continue drawing the last section during this time, without leaving it blank.
  const [shown, setShown] = useState<SettingsSection>(section ?? 'general');
  if (section && section !== shown) setShown(section);

  useEffect(() => {
    const open = section !== null;
    // When the pop-up window opens, focus on the currently selected partition; otherwise, focus on the first item in the sidebar.
    // The focus box is in the account, and the selected state is in the settings. There is a misalignment.
    if (open && !wasOpen.current) {
      navRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
    }
    wasOpen.current = open;
  }, [section]);

  useEffect(() => {
    if (!section) return;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [section]);

  /*
   * HeroUI `Modal`: Escape, dot mask for closing, and focus selection switched to React Aria. There is also an additional pop-up layer (exit, delete account).
   * When using the “Escape” function, it only cancels the topmost layer of changes made. With just one button press, two layers of changes are canceled at once. As a result, users may think they have canceled more changes than actually did.
   */
  return (
    <Modal.Backdrop
      {...MODAL_BACKDROP_PROPS}
      isOpen={section !== null}
      isDismissable
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Modal.Container
        placement="center"
        className={`${modalViewportPadding()} h-full w-full sm:w-full`}
      >
        <Modal.Dialog
          data-testid="settings-dialog"
          aria-label="Pressay 设置"
          className="h-full max-h-[600px] w-full max-w-[900px] flex-row overflow-hidden p-0"
        >
          {/* The partition navigation bar does not have a separate bottom border; it is on the same pop-up surface as the main text, separated by a single `separator` vertical line.
              The neutral selection can be distinguished under both light and dark colors. */}
          <nav
            ref={navRef}
            className="flex w-[190px] shrink-0 flex-col gap-0.5 border-r border-separator px-3 py-5"
          >
            {SECTIONS.map((item) => (
              <NavButton
                key={item.key}
                label={item.label}
                current={item.key === shown}
                onPress={() => onSectionChange(item.key)}
              >
                {item.icon}
              </NavButton>
            ))}
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            {/* The title bar should only contain the name of the current partition: an additional line for the partition summary from the old "Pressay Settings", followed by a full-width line. All three elements convey the same message. */}
            <header className="flex h-[68px] shrink-0 items-center justify-between gap-6 px-9">
              <h1 className="min-w-0 truncate text-xl font-semibold tracking-tight text-foreground">
                {SECTIONS.find((item) => item.key === shown)?.label}
              </h1>
              <CloseButton aria-label="关闭" onPress={onClose} />
            </header>

            <div
              ref={scrollRef}
              data-testid="settings-content-scroll"
              className="min-h-0 flex-1 scrollbar-thin overflow-y-auto px-9 pt-1 pb-7"
            >
              {shown === 'account' ? <AccountPane /> : null}
              {shown === 'general' ? <GeneralPane onOpenHistory={onOpenHistory} /> : null}
              {shown === 'about' ? <AboutPane /> : null}
              {shown === 'help' ? <HelpPane /> : null}
            </div>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
