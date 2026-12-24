import { useEffect, useRef, useState, type ReactNode } from 'react';

import { CloseButton, Modal } from '@heroui/react';

import { MODAL_BACKDROP_PROPS, modalViewportPadding } from '../../shared/modal.js';
import { NavButton } from '../nav-button.js';
import { GearIcon, HelpIcon, InfoIcon, UserIcon } from '../../shared/icons.js';

import type { UpdateState } from '../../../shared/desktop-status.js';
import { useDesktopLocalization } from '../../shared/i18n.js';
import { AboutPane } from './about-pane.js';
import { AccountPane } from './account-pane.js';
import { GeneralPane } from './general-pane.js';
import { HelpPane } from './help-pane.js';
import './settings.css';

/** Settings stays above the active page so closing it preserves the current task. */
export type SettingsSection = 'account' | 'general' | 'help' | 'about';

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
  { key: 'help', label: '帮助', icon: <HelpIcon /> },
  { key: 'about', label: '关于', icon: <InfoIcon /> },
];

export function SettingsDialog({
  section,
  updates,
  showPrivacy = false,
  onSectionChange,
  onOpenHistory,
  onClose,
}: {
  /** null indicates closure. */
  section: SettingsSection | null;
  updates: UpdateState;
  showPrivacy?: boolean;
  onSectionChange: (section: SettingsSection) => void;
  onOpenHistory: () => void;
  onClose: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const scrollRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  // When closing the window, the exit animation of HeroUI must still play: continue drawing the last section during this time, without leaving it blank.
  const [shown, setShown] = useState<SettingsSection>(section ?? 'general');
  if (section && section !== shown) setShown(section);

  useEffect(() => {
    const open = section !== null;
    // Align initial keyboard focus with the visible section.
    if (open && !wasOpen.current) {
      navRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
    }
    wasOpen.current = open;
  }, [section]);

  useEffect(() => {
    if (!section) return undefined;
    if (section === 'general' && showPrivacy) {
      const frame = requestAnimationFrame(() => {
        scrollRef.current
          ?.querySelector('#settings-privacy-group')
          ?.scrollIntoView({ block: 'start' });
      });
      return () => cancelAnimationFrame(frame);
    }
    scrollRef.current?.scrollTo({ top: 0 });
    return undefined;
  }, [section, showPrivacy]);

  // Let React Aria dismiss only the topmost dialog on Escape.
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
          className="h-full max-h-[596px] w-full max-w-[864px] flex-row gap-0 overflow-hidden rounded-[20px] p-0"
        >
          {/* The partition navigation bar does not have a separate bottom border; it is on the same pop-up surface as the main text, separated by a single `separator` vertical line.
              The neutral selection can be distinguished under both light and dark colors. */}
          <nav
            ref={navRef}
            className="flex w-[184px] [@media(max-width:760px)]:w-[148px] shrink-0 flex-col gap-0.5 border-r border-separator px-3 py-6"
          >
            {SECTIONS.map((item) => (
              <NavButton
                key={item.key}
                label={item.label}
                badge={
                  item.key === 'about' && updates.status === 'downloaded' ? (
                    <span
                      role="img"
                      aria-label={t('alert.update_ready')}
                      className="size-2 rounded-full bg-accent"
                    />
                  ) : null
                }
                current={item.key === shown}
                onPress={() => onSectionChange(item.key)}
              >
                {item.icon}
              </NavButton>
            ))}
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            {/* The title bar should only contain the name of the current partition: an additional line for the partition summary from the old "Pressay Settings", followed by a full-width line. All three elements convey the same message. */}
            <header className="flex h-[68px] shrink-0 items-center justify-between gap-6 pr-5 pl-9 [@media(max-width:760px)]:pl-5">
              <h1 className="min-w-0 truncate text-xl font-semibold tracking-tight text-foreground">
                {SECTIONS.find((item) => item.key === shown)?.label}
              </h1>
              <CloseButton aria-label="关闭" onPress={onClose} />
            </header>

            <div
              ref={scrollRef}
              data-testid="settings-content-scroll"
              className="min-h-0 flex-1 scrollbar-thin overflow-y-auto settings-content px-9 pt-1 pb-8 [@media(max-width:760px)]:px-5"
            >
              {shown === 'account' ? <AccountPane /> : null}
              {shown === 'general' ? <GeneralPane onOpenHistory={onOpenHistory} /> : null}
              {shown === 'help' ? <HelpPane /> : null}
              {shown === 'about' ? <AboutPane updates={updates} /> : null}
            </div>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
