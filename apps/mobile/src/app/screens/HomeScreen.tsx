import React, { useEffect, useMemo, useState } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import {
  Alert as Notice,
  Button as HeroButton,
  Card as HeroCard,
  CloseButton,
  Skeleton,
} from 'heroui-native';

import { formatInsightCount, insightDurationParts, summarizeInsights } from '@pressay/insights';

import { useApp } from '../AppProvider';
import { permissionRecoveryAction } from '../../domain/device-readiness';
import { missingPermissionGate } from '../../domain/onboarding';
import { acknowledgeQuotaNotice, activeQuotaNotice } from '../../domain/quota-notice';
import { mobileRuntime } from '../../native/mobile-runtime';
import type { PlatformInfo } from '../../native/mobile-runtime';
import { IS_HARMONY, KEYBOARD_PLATFORM } from '../../native/platform';
import { quotaRecoveryKey } from '../../services/api-error';
import { useOpenSettingsWithGuide } from '../../ui/permission-guide/open-settings';
import { FullAccessPage, KeyboardPage, MicrophonePage } from './PermissionPages';
import {
  Button,
  Card,
  Heading,
  MenuSheet,
  PageHeader,
  Progress,
  Screen,
} from '../../ui/primitives';
import { showAlert } from '../../ui/AlertDialog';
import { showToast } from '../../ui/Toast';
import { SwitchKeyboardArt } from '../../ui/SwitchKeyboardArt';
import { SwitchKeyboardStep } from './OnboardingScreen';
import { Icon } from '../../ui/Icon';
import { useTheme, type Theme } from '../../ui/theme';
import { localeTag, localizedWebUrl, Text, translate, useLocale } from '../../ui/i18n';

export function HomeScreen({ onUpgrade }: { onUpgrade(): void }): React.JSX.Element {
  const { state, stats, statsSettled, dispatch } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const openSettingsWithGuide = useOpenSettingsWithGuide();
  const [keyboardEnabled, setKeyboardEnabled] = useState(false);
  const [keyboardSelected, setKeyboardSelected] = useState(false);
  const [keyboardFullAccess, setKeyboardFullAccess] = useState(false);
  const [keyboardLastSeenAt, setKeyboardLastSeenAt] = useState(0);
  const [keyboardSetupAttempted, setKeyboardSetupAttempted] = useState(false);
  // Do not switch pages until the device status is read for the first time, to avoid the default value causing the page to flash on the home screen first.
  const [platformLoaded, setPlatformLoaded] = useState(false);
  const [microphone, setMicrophone] = useState<PlatformInfo['microphone']>('not-determined');
  const [microphoneRequestAttempted, setMicrophoneRequestAttempted] = useState(false);
  const [showReturnHint, setShowReturnHint] = useState(false);
  const [returnHintDismissed, setReturnHintDismissed] = useState(false);
  const [desktopSnoozed, setDesktopSnoozed] = useState(false);
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    const refresh = () =>
      mobileRuntime
        .getPlatformInfo()
        .then((info) => {
          if (!mounted) return;
          setKeyboardEnabled(info.keyboardEnabled);
          setKeyboardSelected(info.keyboardSelected);
          setKeyboardFullAccess(info.keyboardFullAccess);
          setKeyboardLastSeenAt(info.keyboardLastSeenAt);
          setPlatformLoaded(true);
          setMicrophone(info.microphone);
          // The keyboard opened due to the host app being unreachable, pressingay: pending silent reconstruction in the foreground.
          // Prompt the user to return to the original App to continue, without any page operations required.
          setShowReturnHint(
            !returnHintDismissed && info.voiceStandbyRecoveryRequestedAt > Date.now() / 1_000 - 300,
          );
        })
        .catch(() => undefined);
    void refresh();
    // The status only indicates whether the native standby session is truly available, without pretending persistent preferences as currently ready.
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, 1_000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [returnHintDismissed]);

  const recoverMicrophone = async () => {
    const action =
      KEYBOARD_PLATFORM === 'android' && microphone === 'denied' && !microphoneRequestAttempted
        ? 'request'
        : permissionRecoveryAction(microphone);
    // Marked after the prompt is answered, so the page does not turn into "Go to Settings" behind it.
    if (action === 'request') await mobileRuntime.requestMicrophonePermission();
    if (action === 'request') setMicrophoneRequestAttempted(true);
    if (action === 'open-settings') await openSettingsWithGuide('microphone');
    const info = await mobileRuntime.getPlatformInfo().catch(() => null);
    if (info) setMicrophone(info.microphone);
  };

  const realtime = Boolean(stats?.speechFileCapabilities?.enabled);
  const quota = stats?.quota;
  const hasStats = stats !== null;
  // The first data retrieval is a block loading process, with four numerical values used for the HeroUI Skeleton. Placeholders and online instructions are displayed only after a conclusion is reached (failure). (components「Waiting»).
  const statsPending = !hasStats && !statsSettled;
  // Active form of wait_quota: When the quota is exhausted, display the recovery time according to the periodEndsAt of /v1/me.
  const quotaExhaustedLabel =
    quotaRecoveryKey(quota?.periodEndsAt, locale) ?? 'mobile.notifications.quota_empty';
  const quotaProgress = quota?.wordsLimitPerPeriod
    ? Math.min(1, quota.wordsUsedThisPeriod / quota.wordsLimitPerPeriod)
    : 0;
  const quotaNotice = realtime
    ? null
    : activeQuotaNotice(quota, state.ownerId, state.device.quotaNoticeAcknowledgment);
  // The display rules for homepage statistics are described in the product behavior. The numerical conversions are shared with the desktop version.
  const summary = stats ? summarizeInsights(stats.stats) : null;
  const tag = localeTag(locale);
  const entitlementLabel = stats?.entitlement.source === 'pro' ? 'Pro' : 'Free';

  // When permissions are insufficient, the entire page is replaced with the corresponding permissions page, in the same order as Typeless. Once corrected, the page will return to the homepage upon every second review.
  const gate = missingPermissionGate(
    {
      loaded: platformLoaded,
      microphone,
      keyboardEnabled,
      keyboardSelected,
      keyboardFullAccess,
      keyboardLastSeenAt,
    },
    KEYBOARD_PLATFORM,
  );
  if (gate === 'microphone') {
    const denied =
      microphone === 'denied' && (KEYBOARD_PLATFORM !== 'android' || microphoneRequestAttempted);
    return (
      <Screen>
        <View style={styles.gatePage}>
          <MicrophonePage denied={denied} onPress={recoverMicrophone} />
        </View>
      </Screen>
    );
  }
  if (gate === 'addKeyboard') {
    return (
      <Screen>
        <View style={styles.gatePage}>
          <KeyboardPage
            incomplete={keyboardSetupAttempted && !keyboardEnabled}
            onPress={() => {
              setKeyboardSetupAttempted(true);
              void openSettingsWithGuide('keyboard');
            }}
          />
        </View>
      </Screen>
    );
  }
  if (gate === 'fullAccess') {
    return (
      <Screen>
        <View style={styles.gatePage}>
          <FullAccessPage onPress={() => void openSettingsWithGuide('fullAccess')} />
        </View>
      </Screen>
    );
  }
  if (gate === 'switchKeyboard' && IS_HARMONY) {
    // HarmonyOS: hold the globe key under the keyboard (the system picker dialog is not usable), as in onboarding.
    return (
      <Screen>
        <View style={styles.gatePage}>
          <SwitchKeyboardStep
            missingFullAccess={false}
            onOpenSettings={() => void mobileRuntime.openKeyboardSettings()}
            onShowPicker={() => undefined}
          />
        </View>
      </Screen>
    );
  }
  if (gate === 'switchKeyboard') {
    return (
      <Screen>
        <View style={styles.switchPage}>
          <View>
            <Heading>切换到 Pressay</Heading>
            <Text style={styles.switchDescription}>点下方「切换键盘」，然后选择 Pressay。</Text>
            <SwitchKeyboardArt />
          </View>
          <Button label="切换键盘" onPress={() => void mobileRuntime.showKeyboardPicker()} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen header={<PageHeader brand />}>
      {Platform.OS === 'ios' && showReturnHint ? (
        <Notice style={styles.warningCard}>
          <Notice.Indicator />
          <Notice.Content style={styles.warningContent}>
            <Notice.Title>{translate(locale, '麦克风已就绪')}</Notice.Title>
            <Notice.Description>
              {translate(locale, 'mobile.notifications.ready_body')}
            </Notice.Description>
            <Button
              label="知道了"
              onPress={() => setReturnHintDismissed(true)}
              size="sm"
              style={styles.warningAction}
              variant="tertiary"
            />
          </Notice.Content>
        </Notice>
      ) : null}

      {/* Both standby recovery and quota exceeding are indicated as HeroUI Alerts, with the quota set to the warning level. */}
      {quotaNotice ? (
        <Notice status="warning" style={styles.warningCard}>
          <Notice.Indicator />
          <Notice.Content style={styles.warningContent}>
            <Notice.Title>
              {translate(
                locale,
                quotaNotice.level === 'exhausted'
                  ? 'mobile.notifications.quota_empty'
                  : 'mobile.quota.notice.low_title',
              )}
            </Notice.Title>
            <Notice.Description>
              {quotaNotice.level === 'exhausted'
                ? translate(locale, quotaExhaustedLabel)
                : translate(locale, 'mobile.quota.notice.usage_body')}
            </Notice.Description>
            <Button
              label="知道了"
              onPress={() =>
                dispatch({
                  type: 'patch-device',
                  patch: { quotaNoticeAcknowledgment: acknowledgeQuotaNotice(quotaNotice) },
                })
              }
              size="sm"
              style={styles.warningAction}
              variant="tertiary"
            />
          </Notice.Content>
        </Notice>
      ) : null}

      <Card style={styles.statsCard}>
        {/*
         * The skeleton block is hidden from screen readers. It is a short status announcement from the same block: when in transit, the four items are combined into a screen reader-friendly element.
         * Read-only status: "Reading statistics", no placeholders read individually.
         */}
        <View
          accessibilityLabel={
            statsPending ? translate(locale, 'mobile.home.stats_loading') : undefined
          }
          accessibilityState={statsPending ? { busy: true } : undefined}
          accessible={statsPending ? true : undefined}
        >
          <View style={styles.statsRow}>
            <Metric
              label="节省的时间"
              loading={statsPending}
              parts={summary ? durationMetric(summary.savedMinutes, tag) : UNKNOWN_METRIC}
            />
            <Metric
              label="累计字数"
              loading={statsPending}
              parts={
                summary
                  ? [{ value: formatInsightCount(summary.words, locale), unit: '字' }]
                  : UNKNOWN_METRIC
              }
            />
          </View>
          <View style={[styles.statsRow, styles.statsRowGap]}>
            <Metric
              label="总口述时间"
              loading={statsPending}
              parts={
                summary?.dictationMinutes != null
                  ? durationMetric(summary.dictationMinutes, tag)
                  : UNKNOWN_METRIC
              }
            />
            <Metric
              label="平均口述速度"
              loading={statsPending}
              parts={
                summary && summary.wordsPerMinute > 0
                  ? [{ value: `${Math.round(summary.wordsPerMinute)}`, unit: '每分钟字数' }]
                  : UNKNOWN_METRIC
              }
            />
          </View>
        </View>
        {!hasStats && !statsPending ? (
          <Text style={styles.statsUnavailable}>统计会在联网后更新</Text>
        ) : null}
      </Card>

      {stats?.entitlement.source !== 'pro' && quota?.wordsLimitPerPeriod ? (
        // Card title: HeroUI `Card.Title`; no separator line between the title and the usage amount, same as the official cards and desktop quota cards.
        <Card style={styles.usageCard}>
          <HeroCard.Title style={styles.usageTitle}>
            {realtime
              ? translate(locale, 'mobile.quota.realtime_title')
              : quota.noticeLevel === 'exhausted'
                ? translate(locale, quotaExhaustedLabel)
                : translate(locale, 'mobile.quota.compat_title', { plan: entitlementLabel })}
          </HeroCard.Title>
          <View style={styles.usageRow}>
            {realtime ? (
              <Text localize={false} style={styles.usageUsed}>
                {translate(locale, 'mobile.quota.realtime_usage', {
                  used: Math.min(
                    quota.wordsUsedThisPeriod,
                    quota.wordsLimitPerPeriod,
                  ).toLocaleString(localeTag(locale)),
                  limit: quota.wordsLimitPerPeriod.toLocaleString(localeTag(locale)),
                })}
              </Text>
            ) : (
              <>
                <Text style={styles.usageUsed}>
                  {quota.wordsUsedThisPeriod.toLocaleString(localeTag(locale))} /{' '}
                </Text>
                <Text style={styles.usageLimit}>
                  {quota.wordsLimitPerPeriod.toLocaleString(localeTag(locale))}
                </Text>
                <Text
                  localize={false}
                  style={styles.usageUnit}
                >{` ${translate(locale, '字')}`}</Text>
              </>
            )}
            {!realtime ? (
              <HeroButton
                accessibilityLabel={translate(locale, '本期额度')}
                hitSlop={6}
                isIconOnly
                onPress={() =>
                  showAlert(
                    translate(locale, '本期额度'),
                    translate(locale, 'mobile.quota.compat_info'),
                    [{ text: translate(locale, '确定') }],
                  )
                }
                size="sm"
                style={styles.usageInfo}
                variant="ghost"
              >
                <Icon color={theme.muted} name="info" size={18} />
              </HeroButton>
            ) : null}
          </View>
          {/*
           * The status is not an ornament: Exhaustion and impending end must be visible on the bar, a read-only copy is not enough.
           * The progress bar will usually display the default emphasized blue color (color「Emphasized Blue」for progress bars), and will switch to warning when it is almost full, and to danger when it is completely full.
           */}
          <Progress
            tint={
              realtime
                ? undefined
                : quota.noticeLevel === 'exhausted'
                  ? theme.danger
                  : quota.noticeLevel === 'low'
                    ? theme.warning
                    : undefined
            }
            value={quotaProgress}
          />
          {realtime ? (
            <>
              <Text style={styles.usageCaption}>
                {translate(
                  locale,
                  quota.noticeLevel === 'exhausted'
                    ? 'mobile.quota.realtime_exhausted'
                    : 'mobile.quota.realtime_available',
                )}
              </Text>
              {quota.noticeLevel === 'exhausted' && quota.periodEndsAt ? (
                <Text style={styles.usageCaption}>
                  {translate(locale, 'mobile.quota.realtime_reset', {
                    time: new Intl.DateTimeFormat(localeTag(locale), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(new Date(quota.periodEndsAt)),
                  })}
                </Text>
              ) : null}
            </>
          ) : (
            <Text style={styles.usageCaption}>
              额度每周一自动重置，用量以服务端已完成的口述为准。
            </Text>
          )}
          {stats?.entitlement.source === 'free' ? (
            <Button
              label={realtime ? 'mobile.quota.upgrade_pro' : 'mobile.home.upgrade'}
              onPress={
                // HarmonyOS has no store channel yet: the website's pricing page sells Pro to the same account,
                // and the entitlement reaches the app like any web purchase.
                IS_HARMONY
                  ? () => {
                      void mobileRuntime
                        .openUrl(localizedWebUrl(locale, '/pricing'))
                        .catch(() => showToast('请稍后重试'));
                    }
                  : onUpgrade
              }
              size="sm"
              variant="primary"
              style={styles.upgradeButton}
            />
          ) : null}
        </Card>
      ) : null}

      {!state.device.desktopBannerDismissed && !desktopSnoozed ? (
        <Card style={styles.desktopCard}>
          <View style={styles.desktopHeader}>
            <HeroCard.Title style={styles.desktopTitle}>
              {translate(locale, '在桌面上使用 Pressay')}
            </HeroCard.Title>
            <CloseButton
              accessibilityLabel={translate(locale, '桌面版提示选项')}
              onPress={() => setDesktopMenuOpen(true)}
            />
          </View>
          <View style={styles.desktopBottom}>
            {/*
             * The only action in the card, and the only active operation on the homepage: Take HeroUI from the official card footer `primary`, and the small actions in the card are `sm`
             *. It cannot determine whether the user wants Windows or macOS on the mobile device, and does not copy a download link for them.
             * Open the website of the current language directly using the system browser, and download it according to the device provided by the website.
             */}
            <Button
              label="mobile.home.visit_website"
              onPress={() => {
                void mobileRuntime
                  .openUrl(localizedWebUrl(locale))
                  .catch(() => showToast('请稍后重试'));
              }}
              size="sm"
            />
            {/* The schematic symbol for the desktop version is a linear icon on the monitor, identical to the desktop boot symbol, without the need for Unicode symbols. */}
            <Icon color={theme.border} name="display" size={28} />
          </View>
        </Card>
      ) : null}

      {/*
       * The choice of keeping or removing the close button is located in the bottom menu of HeroUI `Menu`: both options simply collapse this card.
       * Do not destroy anything, do not take `danger`.
       */}
      <MenuSheet
        items={[
          { key: 'snooze', label: '稍后提醒', onSelect: () => setDesktopSnoozed(true) },
          {
            key: 'dismiss',
            label: '不再显示',
            onSelect: () =>
              dispatch({ type: 'patch-device', patch: { desktopBannerDismissed: true } }),
          },
        ]}
        label="在桌面上使用 Pressay"
        onClose={() => setDesktopMenuOpen(false)}
        visible={desktopMenuOpen}
      />
    </Screen>
  );
}

type MetricPart = { value: string; unit: string };

const UNKNOWN_METRIC: MetricPart[] = [{ value: '—', unit: '' }];

/** The unit of time for each segment is the localized key, translated by Metric in the current language. */
function durationMetric(minutes: number, tag: string): MetricPart[] {
  return insightDurationParts(minutes).map((part) => ({
    value: part.value.toLocaleString(tag),
    unit: part.unit === 'hours' ? '小时' : '分钟',
  }));
}

/**
 * Statistical note: The value is placed above, and the name below. When `loading`, the value occupies the same height as the HeroUI Skeleton, and the name is displayed as usual.
 *; The screen reading is handled by a short status message in the outer statistics section.
 */
function Metric({
  label,
  parts,
  loading = false,
}: {
  label: string;
  parts: MetricPart[];
  loading?: boolean;
}): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.metric}>
      {loading ? (
        <View style={styles.metricSkeleton}>
          <Skeleton className="h-6 w-24 rounded-md" />
        </View>
      ) : (
        <Text>
          {parts.map((part, index) => (
            <React.Fragment key={index}>
              <Text localize={false} style={styles.metricValue}>
                {part.value}
              </Text>
              <Text localize={false} style={styles.metricUnit}>
                {part.unit ? ` ${translate(locale, part.unit)}` : ''}
              </Text>
            </React.Fragment>
          ))}
        </Text>
      )}
      <Text style={styles.metricLabel}>{label}</Text>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    switchPage: { flex: 1, justifyContent: 'space-between', gap: 24, paddingTop: 28 },
    switchDescription: {
      fontSize: 16,
      lineHeight: 24,
      color: theme.muted,
      marginTop: 12,
      marginBottom: 28,
    },
    warningCard: { marginBottom: 16 },
    warningContent: { gap: 2 },
    warningAction: { alignSelf: 'flex-start', marginTop: 10 },
    gatePage: { flex: 1, paddingTop: 8 },
    // The margin inside the card is set to 16, which is the default value for HeroUI Card. The statistical values are presented in HeroUI's text-2xl size (24/32, tracking-tight), and the names are in 14-point font with a lighter color scheme.
    statsCard: { padding: 20, borderRadius: 22 },
    statsRow: { flexDirection: 'row' },
    statsRowGap: {
      marginTop: 22,
      paddingTop: 18,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.border,
    },
    statsUnavailable: { fontSize: 12, color: theme.muted, marginTop: 16 },
    metric: { flex: 1 },
    // The Skeleton is centered vertically at the same height as the numerical lines (line height of 32 for a 24-point font). This ensures that the card does not jump when the values are retrieved.
    metricSkeleton: { height: 32, justifyContent: 'center' },
    metricValue: {
      fontSize: 24,
      lineHeight: 32,
      fontWeight: '600',
      color: theme.foreground,
      letterSpacing: -0.6,
    },
    metricUnit: { fontSize: 12, fontWeight: '500', color: theme.foreground },
    metricLabel: { fontSize: 14, lineHeight: 20, color: theme.muted, marginTop: 2 },
    usageCard: { padding: 16, marginTop: 16 },
    usageTitle: { marginBottom: 8 },
    usageRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
    usageUsed: {
      fontSize: 24,
      lineHeight: 32,
      fontWeight: '600',
      color: theme.foreground,
      letterSpacing: -0.6,
    },
    usageLimit: {
      fontSize: 24,
      lineHeight: 32,
      fontWeight: '600',
      color: theme.muted,
      letterSpacing: -0.6,
    },
    usageUnit: { fontSize: 14, fontWeight: '500', color: theme.muted },
    usageInfo: { marginLeft: 2 },
    usageCaption: { fontSize: 14, lineHeight: 20, color: theme.muted, marginTop: 12 },
    upgradeButton: { marginTop: 12 },
    desktopCard: { padding: 16, marginTop: 16 },
    desktopHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    desktopTitle: { flexShrink: 1 },
    desktopBottom: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      marginTop: 12,
    },
  });
