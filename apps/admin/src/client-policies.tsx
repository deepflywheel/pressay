import {
  Button,
  Card,
  Form,
  Input,
  Label,
  Modal,
  Skeleton,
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
import {
  CLIENT_POLICY_LINE_SCHEMA,
  CLIENT_VERSION_SCHEMA,
  resolveClientPolicy,
  type ClientKind,
  type ClientPolicyLine,
} from '@pressay/contracts';
import { useEffect, useState } from 'react';
import { adminApi, ApiError } from './api.js';
import { useI18n, type MessageKey } from './i18n.js';
import { OptionSelect, PendingButton } from './ui.js';

type Policy = ClientPolicyLine & { kind: ClientKind };
const clients = {
  'pressay-macos': ['macOS', 'policy.web', apple, 'desktop'],
  'pressay-windows': ['Windows', 'policy.web', windows, 'desktop'],
  'pressay-ios': ['iOS', 'policy.appStore', phone, 'mobile'],
  'pressay-android-play': ['Android', 'policy.play', android, 'mobile'],
  'pressay-android-direct': ['Android', 'policy.apk', android, 'mobile'],
  'pressay-harmony': ['HarmonyOS', 'policy.gallery', phone, 'mobile'],
} as const satisfies Record<ClientKind, readonly [string, MessageKey, typeof phone, string]>;
const states = ['unsupported', 'deprecated', 'supported'] as const;
const colors = { unsupported: 'text-danger', deprecated: 'text-accent', supported: 'text-success' };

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
  const parsed =
    CLIENT_VERSION_SCHEMA.safeParse(minimumVersion).success &&
    CLIENT_VERSION_SCHEMA.safeParse(recommendedVersion).success
      ? CLIENT_POLICY_LINE_SCHEMA.safeParse({ minimumVersion, recommendedVersion })
      : null;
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
      <Modal.Container size="md">
        <Modal.Dialog>
          <Modal.Header>
            <Modal.Heading>{t('policy.editTitle')}</Modal.Heading>
            <Typography color="muted">
              {name} · {t(channel)}
            </Typography>
          </Modal.Header>
          <Form
            className="admin-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (saving || !parsed?.success) return;
              setSaving(true);
              try {
                const updated = await adminApi.saveClientPolicy(token, policy.kind, parsed.data);
                save({ ...updated, kind: policy.kind });
              } catch (reason) {
                setError(reason instanceof ApiError ? reason.messageKey : 'error.save');
                setSaving(false);
              }
            }}
          >
            <Modal.Body className="flex flex-col gap-4">
              <TextField
                isRequired
                isDisabled={saving}
                value={minimumVersion}
                onChange={(v) => {
                  setMinimum(v);
                  setError(null);
                }}
              >
                <Label>{t('policy.minimum')}</Label>
                <Input variant="secondary" />
              </TextField>
              <TextField
                isRequired
                isDisabled={saving}
                value={recommendedVersion}
                onChange={(v) => {
                  setRecommended(v);
                  setError(null);
                }}
              >
                <Label>{t('policy.recommended')}</Label>
                <Input variant="secondary" />
              </TextField>
              <div role="status" className="rounded-xl bg-background p-3 text-sm wrap-anywhere">
                {!parsed?.success ? (
                  <span className="text-danger">{t('policy.invalid')}</span>
                ) : (
                  <>
                    {minimumVersion !== '0.0.0' && (
                      <div>{t('policy.block', { min: minimumVersion })}</div>
                    )}
                    {minimumVersion !== recommendedVersion && (
                      <div>
                        {t('policy.warn', { min: minimumVersion, rec: recommendedVersion })}
                      </div>
                    )}
                    <div>{t('policy.ok', { rec: recommendedVersion })}</div>
                  </>
                )}
              </div>
              <Typography type="body-xs" color="muted">
                {t('policy.check')}
              </Typography>
              {error && (
                <div role="alert" className="text-danger">
                  {t(error)}
                </div>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="ghost" isDisabled={saving} onPress={close}>
                {t('common.cancel')}
              </Button>
              <PendingButton
                type="submit"
                isPending={saving}
                isDisabled={
                  !parsed?.success ||
                  (minimumVersion === policy.minimumVersion &&
                    recommendedVersion === policy.recommendedVersion)
                }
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
  kind,
  setKind,
}: {
  policies: Policy[];
  kind: string;
  setKind(value: string): void;
}) {
  const { t } = useI18n();
  const [version, setVersion] = useState('1.5.0');
  const policy = policies.find((p) => p.kind === kind) ?? policies[0]!;
  const status = CLIENT_VERSION_SCHEMA.safeParse(version).success
    ? resolveClientPolicy({ version, kind: policy.kind }, policy).status
    : null;
  return (
    <Card className="policy-simulator gap-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <Icon icon={calculator} className="size-5 text-accent" />
        <Card.Title>{t('policy.test')}</Card.Title>
        <Typography color="muted" type="body-sm">
          {t('policy.testHelp')}
        </Typography>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <OptionSelect
          variant="secondary"
          className="min-w-0 flex-[2_1_230px]"
          label={t('policy.channel')}
          value={policy.kind}
          onChange={setKind}
          options={policies.map(({ kind: id }) => {
            const [name, channel] = clients[id];
            return { id, label: name + ' · ' + t(channel) };
          })}
        />
        <TextField className="min-w-0 flex-[1_1_140px]" value={version} onChange={setVersion}>
          <Label>{t('policy.version')}</Label>
          <Input variant="secondary" className="font-mono" />
        </TextField>
        <div
          role="status"
          className="flex min-h-10 flex-[3_1_280px] flex-wrap items-center gap-x-3 text-sm text-muted"
        >
          {status ? (
            <>
              <span className={'font-semibold ' + colors[status]}>{t(`policy.${status}`)}</span>
              {t(`policy.${status}Hint`)}
            </>
          ) : (
            t('policy.format')
          )}
        </div>
      </div>
      <div className="policy-ranges">
        <Typography className="policy-range-title" weight="semibold">
          {t('policy.ranges')}
        </Typography>
        {states.map((st, i) => {
          const lo = policy.minimumVersion,
            hi = policy.recommendedVersion;
          if ((!i && lo === '0.0.0') || (i === 1 && lo === hi)) return null;
          return (
            <div key={st} data-match={st === status}>
              <code>{['< ' + lo, lo + ' ≤ v < ' + hi, '≥ ' + hi][i]}</code>
              <span className={colors[st]}>{t(`policy.${st}`)}</span>
            </div>
          );
        })}
        <span className="policy-caption">{policy.kind}</span>
      </div>
    </Card>
  );
}

export function ClientPolicies({ token, refreshKey }: { token: string; refreshKey: number }) {
  const { t } = useI18n();
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [kind, setKind] = useState('');
  const [failed, fail] = useState(false);
  const [filter, setFilter] = useState<'all' | 'desktop' | 'mobile'>('all');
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
  if (failed) return <Typography role="alert">{t('error.load')}</Typography>;
  if (!policies) return <Skeleton className="h-80 rounded-2xl" />;
  const select = (group: typeof filter) =>
    policies.filter((p) => group === 'all' || clients[p.kind][3] === group);
  const visible = select(filter);
  const active = visible.find((p) => p.kind === kind) ?? visible[0];
  return (
    <section className="policy-workspace">
      <Card className="policy-list gap-0 overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 sm:px-6 sm:py-5">
          <div className="flex flex-wrap gap-1 rounded-xl bg-background p-1">
            {(['all', 'desktop', 'mobile'] as const).map((group) => (
              <Button
                key={group}
                size="sm"
                variant="ghost"
                aria-pressed={filter === group}
                className={filter === group ? 'bg-surface shadow-sm' : 'text-muted'}
                onPress={() => setFilter(group)}
              >
                {t(`policy.${group}`)}
                <span className="text-xs">{select(group).length}</span>
              </Button>
            ))}
          </div>
          <Button variant="ghost" size="sm" className="text-accent" onPress={() => showHelp(true)}>
            <Icon icon={info} />
            {t('policy.help')}
          </Button>
        </div>
        <div className="admin-policy-grid admin-policy-head" aria-hidden="true">
          {(['client', 'minimum', 'recommended', 'actions'] as const).map((k) => (
            <span key={k}>{t(`policy.${k}`)}</span>
          ))}
        </div>
        {visible.map((policy) => {
          const { kind } = policy;
          const [name, channel, logo] = clients[kind];
          return (
            <div
              className="admin-policy-grid admin-policy-row"
              data-active={active === policy}
              role="group"
              aria-label={kind}
              key={kind}
            >
              <Button
                variant="ghost"
                className="policy-choose"
                aria-pressed={active === policy}
                onPress={() => setKind(kind)}
              >
                <Icon icon={logo} width={23} />
                <span>
                  {name}
                  <span className="policy-caption">{t(channel)}</span>
                </span>
              </Button>
              {(['minimum', 'recommended'] as const).map((field) => (
                <div key={field}>
                  <div className="admin-policy-label">{t(`policy.${field}`)}</div>
                  <span className="font-mono text-[15px] wrap-anywhere">
                    {policy[`${field}Version`]}
                  </span>
                </div>
              ))}
              <div className="admin-policy-action">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-accent"
                  onPress={() => {
                    edit(policy);
                    setSaved(null);
                  }}
                >
                  <Icon icon={pencil} />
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
        {!visible.length && (
          <Typography className="p-6" color="muted">
            {t('policy.empty')}
          </Typography>
        )}
      </Card>
      {visible.length > 0 && <Simulator policies={visible} kind={kind} setKind={setKind} />}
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
        <Modal.Container>
          <Modal.Dialog>
            <Modal.CloseTrigger aria-label={t('common.close')} />
            <Modal.Header>
              <Modal.Heading>{t('policy.help')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="grid gap-4">
              {states.map((status) => (
                <div key={status}>
                  <div className={colors[status]}>{t(`policy.${status}`)}</div>
                  <Typography type="body-sm">{t(`policy.${status}Rule`)}</Typography>
                </div>
              ))}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </section>
  );
}
