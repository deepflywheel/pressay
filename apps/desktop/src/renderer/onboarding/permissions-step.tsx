import { useState, type ReactNode } from 'react';

import { Alert, Button, Card, Spinner } from '@heroui/react';

import type { PermissionState } from '../../shared/desktop-status.js';
import { bridge } from '../shared/bridge.js';
import {
  CheckIcon,
  InfoIcon,
  LocalHistoryIcon,
  NoRetentionIcon,
  NoTrainingIcon,
} from '../shared/icons.js';
import { useDesktopLocalization } from '../shared/i18n.js';

import { ActionRow, StepColumn, StepTitle } from './layout.js';
import type { OnboardingStep } from './steps.js';

type Permission = 'accessibility' | 'microphone';

/**
 * Permission page similar to Typeless on the same page: two permission cards under the title.
 * The activated card contains a main sentence, sub- sentences, a "Allow" button, and an explanation icon; the allowed cards are marked with a checkmark at the end of the line.
 * In the right column, display the macOS authorization diagram according to the activated permissions. After both are allowed, switch to the privacy card.
 * On macOS, accessibility help also offers recovery for stale system grants.
 */
export function PermissionsStep({
  step,
  permissions,
  platform,
  onBack,
  onNext,
}: {
  step: OnboardingStep;
  permissions: PermissionState;
  platform: string;
  /** The permission page is the first page of the guide: registration is completed after logging in, with no previous step to return from. */
  onBack?: () => void;
  onNext: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [selected, setSelected] = useState<Permission | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Permission | null>(null);
  const granted: Record<Permission, boolean> = {
    accessibility: permissions.accessibility,
    microphone: permissions.microphone === 'granted',
  };
  const ready = granted.accessibility && granted.microphone;
  // Active Card: The one that the user has touched; otherwise, it is the first one that is not yet allowed. If both are allowed, there is no active card.
  const active: Permission | null = ready
    ? null
    : selected && !granted[selected]
      ? selected
      : granted.accessibility
        ? 'microphone'
        : 'accessibility';
  const microphoneDenied =
    permissions.microphone === 'denied' || permissions.microphone === 'restricted';

  const request = async (permission: Permission, action: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setFailed(null);
    try {
      await action();
    } catch {
      setFailed(permission);
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepColumn
      onBack={onBack}
      visual={
        ready ? (
          <PrivacyCard />
        ) : platform === 'darwin' ? (
          <PermissionWalkthrough permission={active ?? 'accessibility'} />
        ) : null
      }
      footer={
        <ActionRow
          right={
            <Button data-testid="permissions-continue" isDisabled={!ready} onPress={onNext}>
              {t('onboarding.continue')}
            </Button>
          }
        />
      }
    >
      <StepTitle>{t(ready ? 'onboarding.permissions_title_thanks' : step.title)}</StepTitle>
      <div className="mt-8 flex flex-col gap-3">
        <PermissionCard
          permission="accessibility"
          granted={granted.accessibility}
          active={active === 'accessibility'}
          busy={busy}
          failed={failed === 'accessibility'}
          actionLabel={t(
            platform === 'darwin'
              ? 'onboarding.permission_open_settings'
              : 'onboarding.request_accessibility',
          )}
          onActivate={() => setSelected('accessibility')}
          onRequest={() =>
            void request('accessibility', () =>
              platform === 'darwin'
                ? bridge().permissions.openSettings('accessibility')
                : bridge().permissions.requestAccessibility(),
            )
          }
          onOpenSettings={() =>
            void request('accessibility', () => bridge().permissions.openSettings('accessibility'))
          }
          onRepair={
            platform === 'darwin'
              ? () =>
                  void request('accessibility', () => bridge().permissions.repairAccessibility())
              : undefined
          }
        />
        <PermissionCard
          permission="microphone"
          granted={granted.microphone}
          active={active === 'microphone'}
          busy={busy}
          failed={failed === 'microphone'}
          actionLabel={t(
            microphoneDenied
              ? 'onboarding.permission_open_settings'
              : 'onboarding.request_microphone',
          )}
          onActivate={() => setSelected('microphone')}
          onRequest={() =>
            void request('microphone', () =>
              microphoneDenied
                ? bridge().permissions.openSettings('microphone')
                : bridge().permissions.requestMicrophone(),
            )
          }
          onOpenSettings={() =>
            void request('microphone', () => bridge().permissions.openSettings('microphone'))
          }
        />
      </div>
    </StepColumn>
  );
}

function PermissionCard({
  permission,
  granted,
  active,
  busy,
  failed,
  actionLabel,
  onActivate,
  onRequest,
  onOpenSettings,
  onRepair,
}: {
  permission: Permission;
  granted: boolean;
  active: boolean;
  busy: boolean;
  failed: boolean;
  actionLabel: string;
  onActivate: () => void;
  onRequest: () => void;
  onOpenSettings: () => void;
  onRepair?: (() => void) | undefined;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [helpOpen, setHelpOpen] = useState(false);
  const primary = t(`onboarding.${permission}_primary`);
  // The permission card is placed directly on `background`. Use the default card of HeroUI: The same format, the activation status only changes the content, not the material.

  if (granted) {
    return (
      <Card
        data-permission={permission}
        data-granted
        className="flex-row items-center justify-between gap-3 p-5"
        render={(props) => <section {...props} />}
      >
        <span className="text-base font-semibold leading-[1.6] text-foreground">{primary}</span>
        <GrantedMark label={t('onboarding.permission_granted')} />
      </Card>
    );
  }
  if (!active) {
    return (
      <Card data-permission={permission} className="p-0" render={(props) => <section {...props} />}>
        {/* Unactivated card can be selected entirely: HeroUI's ghost buttons cover the entire card, with rounded corners matching the card design. */}
        <Button
          variant="ghost"
          fullWidth
          onPress={onActivate}
          className="h-auto justify-start rounded-[inherit] p-5 text-left text-base font-semibold leading-[1.6] whitespace-normal text-foreground"
        >
          {primary}
        </Button>
      </Card>
    );
  }
  return (
    <Card
      data-permission={permission}
      data-active
      className="gap-0 p-5"
      render={(props) => <section {...props} />}
    >
      <p className="text-base font-semibold leading-[1.6] text-foreground">{primary}</p>
      <p className="mt-2 text-sm leading-[1.7] text-muted">
        {t(`onboarding.${permission}_secondary`)}
      </p>
      <div className="mt-4 flex items-center gap-2">
        {/* During system wait times, display the pending circle icon that comes with the button. */}
        <Button
          data-testid={`permission-${permission}-request`}
          isPending={busy}
          onPress={onRequest}
        >
          {({ isPending }) => (
            <>
              {isPending ? <Spinner color="current" size="sm" /> : null}
              {actionLabel}
            </>
          )}
        </Button>
        {/* Description icon: Expand a complete purpose, cover reading, writing, and post-writing terms, not just writing. The icon button next to the action indicates the use of HeroUI Pro tools for tertiary operations. */}
        <Button
          variant="tertiary"
          isIconOnly
          aria-label={t('onboarding.permission_help')}
          aria-expanded={helpOpen}
          onPress={() => setHelpOpen((open) => !open)}
        >
          <InfoIcon size={18} />
        </Button>
      </div>
      {helpOpen ? (
        <div className="mt-3 text-sm leading-[1.7] text-muted">
          <p data-testid={`permission-${permission}-help`}>{t(`onboarding.${permission}_help`)}</p>
          {onRepair ? (
            <div className="mt-3">
              <p>{t('onboarding.accessibility_repair_hint')}</p>
              <Button
                data-testid="permission-accessibility-repair"
                variant="tertiary"
                size="sm"
                isDisabled={busy}
                onPress={onRepair}
              >
                {t('permission.repair_accessibility')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {failed ? (
        <Alert role="alert" status="danger" className="mt-3">
          <Alert.Indicator />
          <Alert.Content className="flex-row flex-wrap items-center gap-3">
            <Alert.Title>{t('onboarding.permission_request_failed')}</Alert.Title>
            <Button variant="danger" size="sm" isDisabled={busy} onPress={onOpenSettings}>
              {t('onboarding.permission_open_settings')}
            </Button>
          </Alert.Content>
        </Alert>
      ) : null}
    </Card>
  );
}

/** Checked the box indicating that permissions have been granted by the system. The system has confirmed this permission. Refer to HeroUI `success` for more details. */
function GrantedMark({ label }: { label: string }): ReactNode {
  return (
    <span
      role="img"
      aria-label={label}
      className="grid size-6 shrink-0 place-items-center rounded-full bg-success text-success-foreground"
    >
      <CheckIcon size={14} />
    </span>
  );
}

/** Right column after both are allowed: The title of the website's privacy section and three promises, with the icon being Gravity UI. */
const PRIVACY_POINTS = [
  { id: 'retention', Icon: NoRetentionIcon },
  { id: 'training', Icon: NoTrainingIcon },
  { id: 'history', Icon: LocalHistoryIcon },
] as const;

function PrivacyCard(): ReactNode {
  const { t } = useDesktopLocalization();
  return (
    <div data-testid="permissions-privacy" className="mx-auto max-w-[360px]">
      <Card className="gap-0 px-7 py-6">
        <h2 className="text-base font-semibold leading-[1.5] tracking-tight text-foreground">
          {t('onboarding.privacy_title')}
        </h2>
        <ul className="mt-5 flex flex-col gap-5">
          {PRIVACY_POINTS.map((point) => (
            <li key={point.id} className="flex items-start gap-3">
              <point.Icon size={24} className="mt-0.5 shrink-0 text-muted" />
              <div className="min-w-0">
                <h3 className="text-sm font-semibold leading-[1.5] tracking-tight text-foreground">
                  {t(`onboarding.privacy_${point.id}_title`)}
                </h3>
                <p className="mt-1 text-xs leading-5 text-muted">
                  {t(`onboarding.privacy_${point.id}_body`)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

/** Right-side demonstration: The macOS authorization interface copied from the code. Two looped animated images of the same size, with the depth changing with system switching. */
const PERMISSION_VISUAL_ALT = {
  accessibility: 'onboarding.permission_visual_accessibility',
  microphone: 'onboarding.permission_visual_microphone',
} as const;

function PermissionWalkthrough({ permission }: { permission: Permission }): ReactNode {
  const { t } = useDesktopLocalization();
  const src = (scheme: 'light' | 'dark'): string =>
    `./artwork/permissions/${permission}-${scheme}.gif`;
  return (
    <picture
      data-permission-visual={permission}
      className="mx-auto block w-full overflow-hidden rounded-xl border border-border"
    >
      <source srcSet={src('dark')} media="(prefers-color-scheme: dark)" />
      <img src={src('light')} alt={t(PERMISSION_VISUAL_ALT[permission])} className="block w-full" />
    </picture>
  );
}
