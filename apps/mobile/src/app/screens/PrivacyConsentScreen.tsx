import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Dialog, Separator } from 'heroui-native';

import { useApp } from '../AppProvider';
import { recordConsent } from '../../domain/consent';
import { Icon, type IconName } from '../../ui/Icon';
import { StepHeading } from '../../ui/StepHeading';
import { Text, translate, useLocale } from '../../ui/i18n';
import { Button, Screen } from '../../ui/primitives';
import { useTheme, type Theme } from '../../ui/theme';

/**
 * Data Transmission Agreement Page: A pre-login page that is not part of the onboarding process. The current account is not registered on this device.
 * Agree to display the entire screen, and only proceed to the guide or homepage after agreeing; it has nothing to do with whether the guide is completed or not, and does not affect the progress of the guide.
 */
export function PrivacyConsentScreen(): React.JSX.Element {
  const { state, dispatch } = useApp();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const confirm = () =>
    dispatch({ type: 'patch-device', patch: recordConsent(state.device, state.ownerId) });
  return (
    <Screen fixed style={styles.screen}>
      <View style={styles.body}>
        <PrivacyStep onContinue={confirm} />
      </View>
    </Screen>
  );
}

function PrivacyStep({ onContinue }: { onContinue(): void }): React.JSX.Element {
  const theme = useTheme();
  const locale = useLocale();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsHeight, setDetailsHeight] = useState<number>();
  const { height: windowHeight } = useWindowDimensions();
  // Leave a title, close button, and margins to avoid the native scrolling area occupying the bottom space of the pop-up.
  const detailsLimit = Math.max(48, Math.floor(windowHeight * 0.85) - 160);
  return (
    <View style={styles.fill}>
      {/* Short screen only scrolls with instructions; the disclosure and authorization buttons are visible when the screen is opened. */}
      <ScrollView bounces={false} style={styles.privacyScroll}>
        <StepHeading title="隐私优先设计" />
        <View style={styles.featureList}>
          <FeatureRow
            description="mobile.consent.audio_body"
            icon="cloud-off"
            title="mobile.consent.audio_title"
          />
          <FeatureRow
            description="mobile.consent.training_body"
            icon="ban"
            title="mobile.consent.training_title"
          />
          <FeatureRow
            description="mobile.consent.history_body"
            icon="smartphone"
            title="mobile.consent.history_title"
          />
        </View>
      </ScrollView>
      <View style={styles.privacyActions}>
        <Separator />
        <Text style={styles.privacyDisclosure}>
          {'mobile.consent.disclosure'}{' '}
          <Text
            accessibilityRole="button"
            onPress={() => setDetailsOpen(true)}
            style={styles.privacyDetailsLink}
          >
            mobile.consent.details_link
          </Text>
        </Text>
        <Button label="同意并继续" onPress={onContinue} />
      </View>
      <Dialog isOpen={detailsOpen} onOpenChange={setDetailsOpen}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content style={styles.privacyDialog}>
            <Dialog.Title>{translate(locale, 'mobile.consent.details_title')}</Dialog.Title>
            <ScrollView
              bounces={false}
              contentContainerStyle={styles.privacyDetails}
              onContentSizeChange={(_, height) => setDetailsHeight(height)}
              style={{
                flexGrow: 0,
                flexShrink: 0,
                height: Math.min(detailsHeight ?? detailsLimit, detailsLimit),
              }}
            >
              <View>
                <Text style={styles.featureTitle}>
                  {1}. <Text>mobile.consent.transfer_title</Text>
                </Text>
                <Text style={styles.featureDescription}>mobile.consent.transfer_body</Text>
              </View>
              <Separator />
              <View>
                <Text style={styles.featureTitle}>
                  {2}. <Text>mobile.consent.transcription_title</Text>
                </Text>
                <Text style={styles.featureDescription}>mobile.consent.transcription_body</Text>
              </View>
              <Separator />
              <View>
                <Text style={styles.featureTitle}>
                  {3}. <Text>mobile.consent.text_title</Text>
                </Text>
                <Text style={styles.featureDescription}>mobile.consent.text_body</Text>
              </View>
            </ScrollView>
            <Button label="关闭" onPress={() => setDetailsOpen(false)} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
    </View>
  );
}

function FeatureRow({
  icon,
  title,
  description,
}: {
  icon: IconName;
  title: string;
  description: string;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.featureRow}>
      <View style={styles.featureIcon}>
        <Icon color={theme.muted} name={icon} size={24} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.featureTitle}>{title}</Text>
        <Text style={styles.featureDescription}>{description}</Text>
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { paddingTop: 10 },
    body: { flex: 1, paddingTop: 26 },
    fill: { flex: 1, justifyContent: 'space-between', gap: 24 },
    featureList: { gap: 18, marginVertical: 24 },
    featureRow: {
      paddingBottom: 16,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
      flexDirection: 'row',
      gap: 13,
      alignItems: 'flex-start',
    },
    featureIcon: {
      width: 42,
      height: 42,
      borderRadius: 12,
      backgroundColor: theme.surfaceSecondary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    featureTitle: { fontSize: 16, fontWeight: '500', color: theme.foreground },
    featureDescription: { fontSize: 14, lineHeight: 22, color: theme.muted, marginTop: 6 },
    privacyScroll: { flex: 1 },
    privacyActions: { gap: 12 },
    privacyDisclosure: {
      paddingTop: 14,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.border,
      fontSize: 14,
      lineHeight: 21,
      color: theme.muted,
    },
    privacyDetailsLink: { color: theme.accent, fontWeight: '500' },
    privacyDialog: { gap: 18 },
    privacyDetails: { gap: 10 },
  });
