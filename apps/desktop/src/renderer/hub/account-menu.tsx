import { useRef, useState, type ReactNode } from 'react';
import { Avatar, Button, Dropdown, Kbd, Label, Separator } from '@heroui/react';
import { Keyboard } from 'react-aria-components';
import type { AuthState } from '../../shared/ipc-contract.js';
import { bridge } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import {
  ChevronUpIcon,
  CommentsIcon,
  GearIcon,
  HelpIcon,
  InfoIcon,
  SignOutIcon,
  UserIcon,
} from '../shared/icons.js';
import type { SettingsSection } from './settings/dialog.js';
import { ContactDialog } from './contact-dialog.js';
import { SignOutDialog } from './settings/sign-out-dialog.js';
import { PlanBadge } from './plan-badge.js';
import './account-menu.css';

export function AccountMenu({
  auth,
  updateReady,
  onOpen,
}: {
  auth: AuthState;
  updateReady: boolean;
  onOpen(section: SettingsSection): void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [contact, setContact] = useState(false);
  const [signOut, setSignOut] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const email = auth.user?.email;
  const avatar = (
    <Avatar key={auth.user?.id} size="sm" className="profile-avatar">
      {auth.avatarUri ? <Avatar.Image src={auth.avatarUri} alt="" /> : null}
      <Avatar.Fallback data-no-localize>
        {email?.[0]?.toUpperCase() ?? <UserIcon />}
      </Avatar.Fallback>
    </Avatar>
  );
  const settingsShortcut = bridge().app.getPlatform() === 'darwin' ? '⌘,' : 'Ctrl+,';
  const items = [
    ['general', GearIcon, t('sidebar.settings'), settingsShortcut],
    ['help', HelpIcon, t('menu.help')],
    ['contact', CommentsIcon, t('help.contact_us')],
    ['about', InfoIcon, t('menu.about', { product: 'Pressay' })],
  ] as const;
  return (
    <div className="side-footer">
      <div aria-hidden className="pressay-ridge profile-landscape" />
      <Dropdown>
        <Button
          ref={trigger}
          variant="ghost"
          className="profile-trigger"
          aria-label={t('sidebar.menu')}
        >
          {avatar}
          <span className="profile-email" data-no-localize>
            {email ?? t('sidebar.account')}
          </span>
          <ChevronUpIcon size={13} />
        </Button>
        <Dropdown.Popover placement="top start" offset={8} className="profile-popover">
          <Dropdown.Menu
            aria-label={t('sidebar.menu')}
            onAction={(key) => {
              trigger.current?.focus();
              if (key === 'sign-out') setSignOut(true);
              else if (key === 'contact') setContact(true);
              else if (key === 'account' || key === 'general' || key === 'help' || key === 'about')
                onOpen(key);
            }}
          >
            <Dropdown.Item
              id="account"
              textValue={t('sidebar.account')}
              aria-label={t('sidebar.account')}
              className="profile-summary"
            >
              {avatar}
              <span className="profile-meta">
                <Label data-no-localize>{email ?? t('sidebar.account')}</Label>
                {auth.quota ? <PlanBadge pro={auth.entitlement?.source === 'pro'} /> : null}
              </span>
            </Dropdown.Item>
            <Separator />
            {items.map(([id, Icon, label, shortcut]) => (
              <Dropdown.Item
                key={id}
                id={id}
                textValue={label}
                aria-label={
                  id === 'about' && updateReady ? `${label} · ${t('alert.update_ready')}` : label
                }
                className="profile-link"
              >
                <Icon />
                <Label>{label}</Label>
                {id === 'about' && updateReady && (
                  <span
                    role="img"
                    aria-label={t('alert.update_ready')}
                    className="size-2 rounded-full bg-accent"
                  />
                )}
                {shortcut ? (
                  <Kbd
                    variant="light"
                    className="ml-auto px-0 text-sm text-muted"
                    render={(props) => <Keyboard {...props} />}
                  >
                    {shortcut}
                  </Kbd>
                ) : null}
              </Dropdown.Item>
            ))}
            <Separator />
            <Dropdown.Item id="sign-out" textValue={t('sidebar.sign_out')} className="profile-link">
              <SignOutIcon />
              <Label>{t('sidebar.sign_out')}</Label>
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
      <ContactDialog open={contact} onClose={() => setContact(false)} />
      <SignOutDialog open={signOut} onClose={() => setSignOut(false)} />
    </div>
  );
}
