import {
  Button,
  Card,
  Form,
  Input,
  Label,
  Link,
  Modal,
  Separator,
  Skeleton,
  Tabs,
  TextField,
  Typography,
} from '@heroui/react';
import { Icon } from '@iconify/react';
import apple from '@iconify-icons/gravity-ui/logo-apple';
import windows from '@iconify-icons/gravity-ui/logo-windows';
import android from '@iconify-icons/gravity-ui/logo-android';
import phone from '@iconify-icons/gravity-ui/smartphone';
import pencil from '@iconify-icons/gravity-ui/pencil';
import info from '@iconify-icons/gravity-ui/circle-info';
import calculator from '@iconify-icons/gravity-ui/calculator';
import check from '@iconify-icons/gravity-ui/circle-check';
import stop from '@iconify-icons/gravity-ui/circle-minus';
import arrow from '@iconify-icons/gravity-ui/arrow-up-right-from-square';
import {
  CLIENT_DOWNLOAD_URLS,
  CLIENT_POLICY_LINE_SCHEMA,
  CLIENT_VERSION_SCHEMA,
  resolveClientPolicy,
  type ClientKind,
  type ClientPolicy,
  type ClientPolicyLine,
} from '@pressay/contracts';
import { useEffect, useState } from 'react';
import { adminApi, ApiError } from './api.js';
import { useI18n, type MessageKey } from './i18n.js';
import { ErrorAlert, OptionSelect, PendingButton, StatusChip } from './ui.js';
import './services.css';

type Policy = ClientPolicyLine & { kind: ClientKind };
type Status = ClientPolicy['status'];
const groups = ['all', 'desktop', 'mobile'] as const;
type Group = (typeof groups)[number];
const clients = {
  'pressay-macos': ['macOS', 'policy.web', apple, 'desktop'],
  'pressay-windows': ['Windows', 'policy.web', windows, 'desktop'],
  'pressay-ios': ['iOS', 'policy.appStore', phone, 'mobile'],
  'pressay-android-play': ['Android', 'policy.play', android, 'mobile'],
  'pressay-android-direct': ['Android', 'policy.apk', android, 'mobile'],
  'pressay-harmony': ['HarmonyOS', 'policy.gallery', phone, 'mobile'],
} as const satisfies Record<
  ClientKind,
  readonly [string, MessageKey, typeof phone, Exclude<Group, 'all'>]
>;
const states = ['unsupported', 'deprecated', 'supported'] as const;
const statusColors = { unsupported: 'danger', deprecated: 'accent', supported: 'success' } as const;
const statusIcons = { unsupported: stop, deprecated: info, supported: check };

function StatusLabel({ status }: { status: Status }) {
  const { t } = useI18n();
  return (
    <span className="svc-state" data-state={statusColors[status]}>
      <Icon icon={statusIcons[status]} width={16} aria-hidden="true" />
      {t(`policy.${status}`)}
    </span>
  );
}

function VersionRanges({ policy, match }: { policy: ClientPolicyLine; match?: Status | null }) {
  const { t } = useI18n();
  const { minimumVersion: min, recommendedVersion: rec } = policy;
  const ranges = {
    unsupported: min !== '0.0.0' && `v < ${min}`,
    deprecated: min !== rec && `${min} ≤ v < ${rec}`,
    supported: `v ≥ ${rec}`,
  };
  return (
    <div className="svc-ranges" role="group" aria-label={t('policy.ranges')}>
      {states.map(
        (status) =>
          ranges[status] && (
            <div
              key={status}
              data-match={status === match}
              aria-current={status === match ? 'true' : undefined}
            >
              <StatusLabel status={status} />
              <span className="font-mono svc-code">{ranges[status]}</span>
            </div>
          ),
      )}
    </div>
  );
}

function PolicyEditor({
  policy,
  token,
  close,
  save,
}: {
  policy: Policy;
  token: string;
  close(): void;
  save(updated: Policy): void;
}) {
  const { t } = useI18n();
  const [minimumVersion, setMinimum] = useState(policy.minimumVersion);
  const [recommendedVersion, setRecommended] = useState(policy.recommendedVersion);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const minimumValid = CLIENT_VERSION_SCHEMA.safeParse(minimumVersion).success;
  const recommendedValid = CLIENT_VERSION_SCHEMA.safeParse(recommendedVersion).success;
  const parsed =
    minimumValid && recommendedValid
      ? CLIENT_POLICY_LINE_SCHEMA.safeParse({ minimumVersion, recommendedVersion })
      : null;
  const unchanged =
    minimumVersion === policy.minimumVersion && recommendedVersion === policy.recommendedVersion;
  const [name, channel] = clients[policy.kind];
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!saving}
      isKeyboardDismissDisabled={saving}
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <Modal.Container size="md" scroll="inside">
        <Modal.Dialog>
          {!saving && <Modal.CloseTrigger aria-label={t('common.close')} />}
          <Modal.Header>
            <Modal.Heading>{t('policy.editTitle')}</Modal.Heading>
            <span className="muted">
              {name} · {t(channel)}
            </span>
          </Modal.Header>
          <Form
            className="svc-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (saving || unchanged || !parsed?.success) return;
              setSaving(true);
              setError(null);
              try {
                const updated = await adminApi.saveClientPolicy(token, policy.kind, parsed.data);
                save({ ...updated, kind: policy.kind });
              } catch (reason) {
                setError(reason instanceof ApiError ? reason.messageKey : 'error.save');
                setSaving(false);
              }
            }}
          >
            <Modal.Body className="svc-modal-body">
              <div className="svc-fields">
                <TextField
                  isRequired
                  isDisabled={saving}
                  isInvalid={!minimumValid || parsed?.success === false}
                  value={minimumVersion}
                  onChange={(value) => {
                    setMinimum(value);
                    setError(null);
                  }}
                >
                  <Label>{t('policy.minimum')}</Label>
                  <Input variant="secondary" className="font-mono svc-code" />
                </TextField>
                <TextField
                  isRequired
                  isDisabled={saving}
                  isInvalid={!recommendedValid || parsed?.success === false}
                  value={recommendedVersion}
                  onChange={(value) => {
                    setRecommended(value);
                    setError(null);
                  }}
                >
                  <Label>{t('policy.recommended')}</Label>
                  <Input variant="secondary" className="font-mono svc-code" />
                </TextField>
              </div>
              <div role="status">
                {parsed?.success ? (
                  <VersionRanges policy={parsed.data} />
                ) : (
                  <span className="text-danger">
                    {t(parsed ? 'policy.order' : 'policy.invalid')}
                  </span>
                )}
              </div>
              <span className="muted">
                {policy.kind === 'pressay-harmony' &&
                  new URL(CLIENT_DOWNLOAD_URLS[policy.kind]).hostname === 'pressay.ai' &&
                  t('policy.harmonyUpdate')}{' '}
                {t('policy.check')}
              </span>
              {error && <ErrorAlert role="alert">{t(error)}</ErrorAlert>}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" isDisabled={saving} onPress={close}>
                {t('common.cancel')}
              </Button>
              <PendingButton
                type="submit"
                isPending={saving}
                isDisabled={!parsed?.success || unchanged}
              >
                {t('policy.save')}
              </PendingButton>
            </Modal.Footer>
          </Form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function Simulator({
  policies,
  policy,
  setKind,
}: {
  policies: Policy[];
  policy: Policy;
  setKind(value: string): void;
}) {
  const { t } = useI18n();
  const [version, setVersion] = useState('1.5.0');
  const status = CLIENT_VERSION_SCHEMA.safeParse(version).success
    ? resolveClientPolicy({ version, kind: policy.kind }, policy).status
    : null;
  const desktop = clients[policy.kind][3] === 'desktop';
  return (
    <Card className="panel svc-simulator">
      <div className="row">
        <Icon icon={calculator} width={20} aria-hidden="true" />
        <Typography.Heading level={2}>{t('policy.test')}</Typography.Heading>
      </div>
      <OptionSelect
        fullWidth
        variant="secondary"
        label={t('policy.channel')}
        value={policy.kind}
        onChange={setKind}
        options={policies.map(({ kind: id }) => {
          const [name, channel] = clients[id];
          return { id, label: name + ' · ' + t(channel) };
        })}
      />
      <TextField fullWidth value={version} isInvalid={!status} onChange={setVersion}>
        <Label>{t('policy.version')}</Label>
        <Input variant="secondary" className="font-mono svc-code" />
      </TextField>
      <div role="status" className="svc-result">
        {status ? (
          <>
            <StatusChip color={statusColors[status]}>{t(`policy.${status}`)}</StatusChip>
            <span className="muted">{t(`policy.${status}Hint`)}</span>
          </>
        ) : (
          <span className="text-danger">{t('policy.format')}</span>
        )}
      </div>
      <VersionRanges policy={policy} match={status} />
      <div className="between">
        <span className="muted svc-id">{policy.kind}</span>
        <Link href={CLIENT_DOWNLOAD_URLS[policy.kind]} target="_blank" rel="noopener noreferrer">
          {t(desktop ? 'policy.manualDownload' : 'policy.updateLink')}
          <Icon icon={arrow} className="ms-1" width={13} aria-hidden="true" />
        </Link>
      </div>
    </Card>
  );
}

export function ClientPolicies({ token, refreshKey }: { token: string; refreshKey: number }) {
  const { t } = useI18n();
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [kind, setKind] = useState('');
  const [failed, fail] = useState(false);
  const [filter, setFilter] = useState<Group>('all');
  const [editing, edit] = useState<Policy | null>(null);
  const [help, showHelp] = useState(false);
  const [saved, setSaved] = useState<ClientKind | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fail(false);
    setPolicies(null);
    setSaved(null);
    edit(null);
    void adminApi
      .clientPolicies(token, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPolicies(result.policies);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [token, refreshKey]);
  if (failed) return <ErrorAlert role="alert">{t('error.load')}</ErrorAlert>;
  if (!policies) return <Skeleton className="h-80 rounded-2xl" />;
  const select = (group: Group) =>
    policies.filter((p) => group === 'all' || clients[p.kind][3] === group);
  const visible = select(filter);
  const active = visible.find((p) => p.kind === kind) ?? visible[0];
  return (
    <section className="svc-main">
      <div className="svc-policy-layout">
        <Card className="panel">
          <div className="between">
            <Tabs
              selectedKey={filter}
              onSelectionChange={(key) => setFilter(key as Group)}
              className="svc-tabs"
            >
              <Tabs.ListContainer>
                <Tabs.List aria-label={t('policy.filter')}>
                  {groups.map((group) => (
                    <Tabs.Tab key={group} id={group} className="svc-tab">
                      {t(`policy.${group}`)}
                      <span className="svc-count">{select(group).length}</span>
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  ))}
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
            <Button variant="ghost" size="sm" onPress={() => showHelp(true)}>
              <Icon icon={info} aria-hidden="true" />
              {t('policy.help')}
            </Button>
          </div>
          <div>
            <div className="svc-channel svc-caption muted" aria-hidden="true">
              {(['client', 'minimumShort', 'recommendedShort', 'actions'] as const).map((k) => (
                <span key={k}>{t(`policy.${k}`)}</span>
              ))}
            </div>
            {visible.map((policy) => {
              const { kind } = policy;
              const [name, channel, logo] = clients[kind];
              return (
                <div
                  className="svc-channel svc-channel-row"
                  data-current={active === policy}
                  role="group"
                  aria-label={kind}
                  key={kind}
                >
                  <Button
                    variant="ghost"
                    className="svc-select"
                    aria-pressed={active === policy}
                    onPress={() => setKind(kind)}
                  >
                    <Icon icon={logo} width={22} aria-hidden="true" />
                    <span>
                      {name}
                      <span className="svc-source">{t(channel)}</span>
                    </span>
                  </Button>
                  {(['minimum', 'recommended'] as const).map((field) => (
                    <div className="svc-line" key={field}>
                      <span className="muted">{t(`policy.${field}Short`)}</span>
                      <span className="font-mono svc-code">{policy[`${field}Version`]}</span>
                    </div>
                  ))}
                  <div className="svc-edit">
                    <Button
                      variant="tertiary"
                      size="sm"
                      onPress={() => {
                        edit(policy);
                        setSaved(null);
                      }}
                    >
                      <Icon icon={pencil} width={14} aria-hidden="true" />
                      {t('policy.edit')}
                    </Button>
                    {saved === kind && (
                      <div role="status" className="text-center text-xs text-success">
                        {t('policy.saved')}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {!visible.length && <Typography color="muted">{t('policy.empty')}</Typography>}
          </div>
          <div className="svc-foot muted">
            <Icon icon={info} aria-hidden="true" />
            {t('policy.selectHelp')}
          </div>
        </Card>
        {active && <Simulator policies={visible} policy={active} setKind={setKind} />}
      </div>
      {editing && (
        <PolicyEditor
          token={token}
          policy={editing}
          close={() => edit(null)}
          save={(updated) => {
            setPolicies(policies.map((p) => (p.kind === updated.kind ? updated : p)));
            setSaved(updated.kind);
            setKind(updated.kind);
            edit(null);
          }}
        />
      )}
      <Modal.Backdrop isOpen={help} onOpenChange={showHelp}>
        <Modal.Container scroll="inside">
          <Modal.Dialog>
            <Modal.CloseTrigger aria-label={t('common.close')} />
            <Modal.Header>
              <Modal.Heading>{t('policy.help')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="svc-modal-body">
              {states.map((status) => (
                <div key={status} className="svc-note">
                  <StatusLabel status={status} />
                  <span className="muted">{t(`policy.${status}Rule`)}</span>
                </div>
              ))}
              <Separator />
              <span className="muted">{t('policy.updateHelp')}</span>
            </Modal.Body>
            <Modal.Footer>
              <Button onPress={() => showHelp(false)}>{t('common.close')}</Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </section>
  );
}
