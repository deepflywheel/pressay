import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Description,
  Form,
  Label,
  Link,
  Modal,
  Separator,
  TextArea,
  TextField,
  Typography,
} from '@heroui/react';
import { Icon } from '@iconify/react';
import arrow from '@iconify-icons/gravity-ui/arrow-up-right-from-square';
import info from '@iconify-icons/gravity-ui/circle-info';
import pause from '@iconify-icons/gravity-ui/circle-pause';
import shield from '@iconify-icons/gravity-ui/shield-check';
import type { AdminSpeechProvider, GetAdminSpeechProvidersResponse } from '@pressay/contracts';
import { ADMIN_CATALOGS, useI18n, type MessageKey } from './i18n.js';
import { adminApi, ApiError } from './api.js';
import {
  DIALOG_ICON_CLASSES,
  ErrorAlert,
  PendingButton,
  PROVIDER_STATUS_CHIP_COLORS,
  StatusChip,
} from './ui.js';
import './services.css';

type Directory = GetAdminSpeechProvidersResponse;
const credentialMinutes = (provider: AdminSpeechProvider) =>
  Math.ceil(provider.maxCredentialTtlSeconds / 60);

// The directory returns free text. Translate only exact, reviewed strings so an updated
// disclosure is immediately visible even before its translation is available.
function localizeDirectory(data: Directory, t: ReturnType<typeof useI18n>['t']): Directory {
  const translate = (value: string, ...keys: MessageKey[]) => {
    const key = keys.find((key) => ADMIN_CATALOGS['zh-CN'][key] === value);
    return key ? t(key) : value;
  };
  return {
    ...data,
    providers: data.providers.map((provider) => ({
      ...provider,
      displayName: translate(provider.displayName, 'speech.bailianName'),
      processingRegion: translate(provider.processingRegion, 'speech.us', 'speech.beijing'),
      audioRetention: translate(
        provider.audioRetention,
        'speech.sonioxRetention',
        'speech.bailianRetention',
      ),
      trainingUse: translate(
        provider.trainingUse,
        'speech.sonioxTraining',
        'speech.bailianTraining',
      ),
    })),
  };
}

function Preferences({ data }: { data: Directory }) {
  const { t, locale } = useI18n();
  const total = data.providers.reduce((sum, p) => sum + p.selectedAccounts, 0);
  const percent = new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const series = data.providers.map((provider, index) => ({
    provider,
    color: index % 5,
    share: total ? provider.selectedAccounts / total : 0,
  }));
  return (
    <Card className="panel">
      <div className="between">
        <Typography.Heading level={2}>{t('speech.preferences')}</Typography.Heading>
        <span className="muted">{t('speech.revision', { revision: data.revision })}</span>
      </div>
      <div className="svc-summary">
        <div>
          <div className="svc-total">{total.toLocaleString(locale)}</div>
          <div className="muted">{t('speech.excluding_auto')}</div>
        </div>
        <div className="svc-compare">
          <div className="svc-track" aria-hidden="true">
            {series.map(({ provider, color, share }) => (
              <span key={provider.id} data-series={color} style={{ width: `${share * 100}%` }} />
            ))}
          </div>
          <div className="between">
            {series.map(({ provider, color, share }) => (
              <div className="svc-legend" key={provider.id}>
                <span data-series={color} aria-hidden="true" />
                {provider.displayName}
                <span className="font-medium">
                  {provider.selectedAccounts.toLocaleString(locale)}
                </span>
                <span className="muted">{total ? percent.format(share) : '—'}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}

function ProviderCard({ provider, change }: { provider: AdminSpeechProvider; change(): void }) {
  const { t } = useI18n();
  const action = t(provider.enabled ? 'speech.disable' : 'speech.enable');
  return (
    <Card className="panel svc-provider" aria-label={provider.displayName}>
      <div className="between">
        <div className="row">
          <Typography.Heading level={2}>{provider.displayName}</Typography.Heading>
          <StatusChip
            color={PROVIDER_STATUS_CHIP_COLORS[provider.enabled ? 'enabled' : 'disabled']}
          >
            {provider.enabled ? t('speech.enabled') : t('speech.disabled')}
          </StatusChip>
        </div>
        <Button
          size="sm"
          variant={provider.enabled ? 'danger-soft' : 'tertiary'}
          onPress={change}
          aria-label={`${action} ${provider.displayName}`}
        >
          {action}
        </Button>
      </div>
      <dl className="svc-kv">
        <dt>{t('speech.id')}</dt>
        <dd>{provider.id}</dd>
        <dt>{t('speech.model')}</dt>
        <dd className="font-mono svc-code">{provider.model}</dd>
        <dt>{t('speech.region')}</dt>
        <dd>{provider.processingRegion}</dd>
        <dt>{t('speech.runtimes')}</dt>
        <dd>
          {provider.requiredCapabilities.length
            ? provider.requiredCapabilities.map((capability) => (
                <span key={capability} title={capability}>
                  {capability === 'websocket_headers' ? t('speech.websocket') : capability}
                </span>
              ))
            : t('speech.capabilities_none')}
        </dd>
        <dt>{t('speech.routing')}</dt>
        <dd>{provider.autoEligible ? t('speech.auto_eligible') : t('speech.manual_only')}</dd>
        <dt>{t('speech.lifetime')}</dt>
        <dd>{t('speech.minutes', { minutes: credentialMinutes(provider) })}</dd>
      </dl>
      <Separator />
      <div className="svc-disclosure">
        <div className="between">
          <div className="row">
            <Icon icon={shield} width={17} aria-hidden="true" />
            <span className="font-medium">{t('speech.disclosure')}</span>
          </div>
          <Link href={provider.privacyPolicyUrl} target="_blank" rel="noopener noreferrer">
            {t('speech.privacy')}
            <Icon icon={arrow} className="ms-1" width={13} aria-hidden="true" />
          </Link>
        </div>
        <div className="muted">
          <span>{provider.audioRetention}</span> <span>{provider.trainingUse}</span>
        </div>
      </div>
    </Card>
  );
}

export function Speech({
  data: directory,
  token,
  onChanged,
}: {
  data: Directory | null;
  token: string;
  onChanged(next: Directory): void;
}) {
  const { t, locale } = useI18n();
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    id: string;
    count: number;
    alreadyChanged: boolean;
  } | null>(null);
  const data = directory && localizeDirectory(directory, t);
  if (!data) return <ErrorAlert role="alert">{t('error.load')}</ErrorAlert>;
  if (!data.providers.length) return <Card className="panel">{t('speech.empty')}</Card>;
  const current = data.providers.find((provider) => provider.id === pending);
  const changed = data.providers.find((provider) => provider.id === notice?.id);
  const candidates = data.providers.filter((p) => p.enabled && p.autoEligible);
  return (
    <section className="stack svc-main">
      {notice && changed && (
        <Alert status="success" role="status">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>
              {notice.alreadyChanged
                ? t('speech.alreadyChanged')
                : changed.enabled
                  ? t('speech.success', { name: changed.displayName })
                  : t('speech.disabledSuccess', {
                      name: changed.displayName,
                      count: notice.count.toLocaleString(locale),
                    })}
            </Alert.Title>
          </Alert.Content>
        </Alert>
      )}
      <Preferences data={data} />
      <div className="svc-pair">
        {data.providers.map((provider) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            change={() => {
              setNotice(null);
              setPending(provider.id);
            }}
          />
        ))}
      </div>
      <div className="svc-foot muted">
        <Icon icon={info} aria-hidden="true" />
        {t('speech.candidates', { count: candidates.length })}
      </div>
      {current && (
        <SpeechDialog
          data={data}
          provider={current}
          token={token}
          onClose={() => setPending(null)}
          onRefreshed={onChanged}
          onSaved={(next, alreadyChanged) => {
            setPending(null);
            setNotice({ id: current.id, count: current.selectedAccounts, alreadyChanged });
            onChanged(next);
          }}
        />
      )}
    </section>
  );
}

function SpeechDialog({
  data,
  provider,
  token,
  onClose,
  onRefreshed,
  onSaved,
}: {
  data: Directory;
  provider: AdminSpeechProvider;
  token: string;
  onClose(): void;
  onRefreshed(next: Directory): void;
  onSaved(next: Directory, alreadyChanged: boolean): void;
}) {
  const { t, locale } = useI18n();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshOnly, setRefreshOnly] = useState<'saved' | 'conflict' | null>(null);
  const disabling = provider.enabled;
  const blocked =
    disabling && !data.providers.some((p) => p.id !== provider.id && p.enabled && p.autoEligible);
  const length = reason.trim().length;
  const valid = length >= 3 && length <= 500;

  // The mutation returns a policy snapshot. Only the directory has current account counts.
  async function refresh(outcome: 'saved' | 'conflict') {
    try {
      const next = await adminApi.speechProviders(token);
      const updated = next.providers.find((p) => p.id === provider.id);
      if (!updated) {
        onClose();
        onRefreshed(next);
      } else if (updated.enabled !== disabling) {
        // A concurrent operator may have completed the requested change. Never silently reverse it.
        onSaved(next, outcome === 'conflict');
      } else {
        onRefreshed(next);
        setRefreshOnly(null);
        setError('error.conflict');
      }
    } catch {
      setRefreshOnly(outcome);
      setError(outcome === 'saved' ? 'speech.savedRefreshFailed' : 'speech.refetchFailed');
    }
  }

  async function save() {
    if (busy || blocked || (!refreshOnly && !valid)) return;
    setBusy(true);
    setError(null);
    try {
      if (refreshOnly) {
        await refresh(refreshOnly);
        return;
      }
      const enabledProviderIds = data.providers
        .filter((p) => (p.id === provider.id ? !disabling : p.enabled))
        .map((p) => p.id);
      await adminApi.replaceSpeechPolicy(token, {
        enabledProviderIds,
        reason: reason.trim(),
        expectedRevision: data.revision,
      });
      await refresh('saved');
    } catch (value) {
      if (value instanceof ApiError && value.action === 'reread_then_retry') {
        await refresh('conflict');
      } else {
        setError(value instanceof ApiError ? value.messageKey : 'error.save');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog>
          {!busy && <Modal.CloseTrigger aria-label={t('common.close')} />}
          <Modal.Header>
            <Modal.Icon className={DIALOG_ICON_CLASSES[disabling ? 'danger' : 'accent']}>
              <Icon icon={disabling ? pause : info} width={20} aria-hidden="true" />
            </Modal.Icon>
            <Modal.Heading>
              {t(disabling ? 'speech.disableTitle' : 'speech.enableTitle', {
                name: provider.displayName,
              })}
            </Modal.Heading>
          </Modal.Header>
          <Form
            className="svc-form"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <Modal.Body className="svc-modal-body">
              {blocked ? (
                <Alert status="danger" role="alert">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>{t('speech.blocked')}</Alert.Title>
                    <Alert.Description>{t('speech.blockedHelp')}</Alert.Description>
                  </Alert.Content>
                </Alert>
              ) : (
                <>
                  <div className="svc-note">
                    <div>
                      {disabling
                        ? t('speech.confirm_disable', {
                            count: provider.selectedAccounts.toLocaleString(locale),
                          })
                        : t('speech.confirm_enable')}
                    </div>
                    <div className="muted">
                      {disabling
                        ? t('speech.expiry', { minutes: credentialMinutes(provider) })
                        : t('speech.review')}
                    </div>
                  </div>
                  <TextField
                    fullWidth
                    isRequired
                    isDisabled={busy || !!refreshOnly}
                    value={reason}
                    onChange={setReason}
                    variant="secondary"
                    isInvalid={reason.length > 0 && !valid}
                  >
                    <Label>{t('operation.reason')}</Label>
                    <TextArea
                      rows={3}
                      placeholder={t(
                        disabling ? 'speech.disableReason' : 'speech.reason_placeholder',
                      )}
                    />
                    <Description className="between">
                      <span>{t('speech.reasonHelp')}</span>
                      <span>{length}/500</span>
                    </Description>
                  </TextField>
                </>
              )}
              {error && <ErrorAlert role="alert">{t(error)}</ErrorAlert>}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" isDisabled={busy} onPress={onClose}>
                {t('common.cancel')}
              </Button>
              {!blocked && (
                <PendingButton
                  type="submit"
                  variant={disabling && !refreshOnly ? 'danger' : 'primary'}
                  isPending={busy}
                  isDisabled={!refreshOnly && !valid}
                >
                  {refreshOnly
                    ? t('common.refresh')
                    : t(disabling ? 'speech.confirmDisable' : 'speech.confirmEnable')}
                </PendingButton>
              )}
            </Modal.Footer>
          </Form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
