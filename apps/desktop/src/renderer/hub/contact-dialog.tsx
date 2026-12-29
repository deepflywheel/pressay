import { useState, type ReactNode } from 'react';
import { Button, Separator } from '@heroui/react';
import { DISCORD_INVITE, SUPPORT_MAILTO } from '../../shared/contact.js';
import { bridge } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { ArrowUpRightIcon, ChevronDownIcon, EnvelopeIcon, QrCodeIcon } from '../shared/icons.js';
import { Modal, ModalBody } from '../shared/modal.js';
import discord from './community/discord.png?inline';
import wechat from './community/wechat.png?inline';

function joinDiscord(): void {
  void bridge().app.openExternal(DISCORD_INVITE);
}

function CommunityCodes(): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const [copyLabel, setCopyLabel] = useState<
    'contact.copy_qr' | 'action.copied' | 'alert.copy_failed'
  >('contact.copy_qr');
  async function copyCode() {
    try {
      const bytes = Uint8Array.from(atob(wechat.split(',')[1]!), (c) => c.charCodeAt(0));
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) }),
      ]);
      setCopyLabel('action.copied');
    } catch {
      setCopyLabel('alert.copy_failed');
    }
  }
  const english = locale === 'en-US';
  const image = 'aspect-square w-full max-w-40 rounded-xl border border-separator bg-white';
  return (
    <div className="grid grid-cols-2 gap-3 py-2 text-center">
      <div className="flex min-w-0 flex-col items-center gap-1">
        <img className={image + ' p-2'} src={wechat} alt={t('contact.wechat')} />
        <span className="mt-1 text-sm font-medium">{t('contact.wechat')}</span>
        <span className="text-xs text-muted">{t('contact.scan_wechat')}</span>
        <Button size="sm" variant="ghost" onPress={copyCode}>
          <span aria-live="polite">{t(copyLabel)}</span>
        </Button>
      </div>
      <Button
        variant="ghost"
        onPress={joinDiscord}
        className={`h-auto min-w-0 self-start flex-col gap-1 p-0 ${english ? 'order-first' : ''}`}
      >
        <img className={image} src={discord} alt="" />
        <span className="mt-1 flex items-center gap-1 text-sm font-medium">
          {t('contact.discord')}
          <ArrowUpRightIcon />
        </span>
        <span className="text-xs font-normal text-muted">{t('contact.scan_camera')}</span>
      </Button>
    </div>
  );
}

function ContactBody(): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const [expanded, setExpanded] = useState(false);
  return (
    <ModalBody>
      {locale === 'en-US' && (
        <>
          <Button fullWidth onPress={joinDiscord}>
            {t('contact.discord')}
            <ArrowUpRightIcon />
          </Button>
          <Button
            fullWidth
            variant="ghost"
            aria-expanded={expanded}
            onPress={() => setExpanded(!expanded)}
          >
            <QrCodeIcon />
            {t('contact.phone')}
            <ChevronDownIcon className={`ml-auto ${expanded ? 'rotate-180' : ''}`} />
          </Button>
        </>
      )}
      {(locale !== 'en-US' || expanded) && <CommunityCodes />}
      <Separator />
      <div className="flex flex-wrap items-center justify-center text-sm text-muted">
        {t('contact.private')}
        <Button
          size="sm"
          variant="ghost"
          onPress={() => void bridge().app.openExternal(SUPPORT_MAILTO)}
        >
          <EnvelopeIcon />
          {t('contact.email')}
        </Button>
      </div>
    </ModalBody>
  );
}

export function ContactDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('help.contact_us')}
      description={t('contact.intro')}
      testId="contact-dialog"
    >
      <ContactBody />
    </Modal>
  );
}
