import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { InputOTP, Typography } from 'heroui-native';
import type { BillingAccountView } from '@pressay/contracts';

import { useApp } from '../AppProvider';
import { clientActionOf, userFacingErrorKey } from '../../services/api-error';
import {
  BrandMark,
  Button,
  ErrorText,
  Field,
  Heading,
  PageHeader,
  Screen,
} from '../../ui/primitives';
import { useTheme, type Theme } from '../../ui/theme';
import { Text, translate, useLocale } from '../../ui/i18n';
import { OTP_INPUT_PLATFORM_PROPS } from '../../ui/otp-input';
import { storeRenewalCopyKey, websiteRenewalCopyKey } from '../../ui/billing-copy';

type Stage = 'email' | 'code';

/**
 * Delete the double confirmation for account deletion.
 *
 * The first step is to manually enter the account email: only to prevent accidental operations. The comparison is completed locally, and no data is sent over the wire.
 * The second step is to send the verification code to the account email (reusable login verification code): Without it, the server will not delete any data.
 * So this layer is not just interface decoration—skipping this page doesn't delete the number.
 *
 * The challengeToken is stored in the AppProvider memory. It is only used to handle the email and verification code entered by the user.
 */
export function DeleteAccountScreen({
  email,
  billingAccount,
  onCancel,
  onManageSubscriptions,
}: {
  email: string;
  billingAccount?: BillingAccountView | null;
  onCancel(): void;
  onManageSubscriptions?(): void;
}): React.JSX.Element {
  const { requestAccountDeletionCode, removeAccount } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [stage, setStage] = useState<Stage>('email');
  const [typedEmail, setTypedEmail] = useState('');
  const [code, setCode] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState<'send' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const emailMatches = normalizeEmail(typedEmail) === normalizeEmail(email);

  useEffect(() => {
    if (seconds <= 0) return;
    const timer = setInterval(() => setSeconds((current) => Math.max(0, current - 1)), 1_000);
    return () => clearInterval(timer);
  }, [seconds]);

  const send = async () => {
    setBusy('send');
    setError(null);
    try {
      const result = await requestAccountDeletionCode();
      setStage('code');
      setCode('');
      setSeconds(result.resendAfterSeconds);
    } catch (caught) {
      setError(translate(locale, userFacingErrorKey(caught, '验证码发送失败，请稍后重试')));
    } finally {
      setBusy(null);
    }
  };

  const confirm = async () => {
    setBusy('delete');
    setError(null);
    try {
      // When successful, AppProvider completes the local cleanup and returns to the login page. This page will be uninstalled, and no redirection will occur here.
      await removeAccount(code);
    } catch (caught) {
      setCode('');
      // Challenge expired (expired, exhausted five attempts, or process interrupted): Go back to issuing the code. The entered email address is retained, just issue another one.
      if (clientActionOf(caught) === 'restart_flow') {
        setStage('email');
        setSeconds(0);
      }
      setError(translate(locale, userFacingErrorKey(caught, '账户删除失败，请稍后重试')));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen
      header={<PageHeader backDisabled={busy !== null} onBack={onCancel} title="删除账户" />}
      revealEndOnKeyboard
    >
      <View style={styles.hero}>
        {stage === 'email' ? (
          <View style={styles.markWrap}>
            <BrandMark size={52} />
          </View>
        ) : null}
        <Heading align="center" type="h3">
          {stage === 'email' ? '永久删除账户？' : 'mobile.account.delete.code_title'}
        </Heading>
        {/* The verification code sentence contains the account email. After translating this entire sentence here, it is displayed as it is without further translation by Text. */}
        <Typography.Paragraph align="center" color="muted" style={styles.body}>
          {stage === 'email'
            ? translate(
                locale,
                '这会删除账户、登录状态和服务端用量记录。本机历史与词典也会在完成后清空，且无法恢复。',
              )
            : translate(locale, 'mobile.account.delete.code_sent', { email })}
        </Typography.Paragraph>
      </View>

      <View style={styles.form}>
        <View style={styles.subscription}>
          <Typography.Paragraph color="muted">
            {translate(locale, 'mobile.billing.delete_warning')}
          </Typography.Paragraph>
          {!billingAccount ? (
            <Typography.Paragraph color="muted">
              {translate(locale, 'mobile.billing.status.error')}
            </Typography.Paragraph>
          ) : null}
          {billingAccount?.storeSubscriptions?.map((subscription) => (
            <View key={subscription.id}>
              <Typography.Paragraph>
                {subscription.provider === 'apple' ? 'Apple App Store' : 'Google Play'}
              </Typography.Paragraph>
              <Typography.Paragraph color="muted">
                {translate(locale, storeRenewalCopyKey(subscription))}
              </Typography.Paragraph>
            </View>
          ))}
          {billingAccount?.subscription ? (
            <View>
              <Typography.Paragraph color="muted">
                {translate(locale, 'mobile.billing.stripe_management')}
              </Typography.Paragraph>
              <Typography.Paragraph color="muted">
                {translate(locale, websiteRenewalCopyKey(billingAccount.subscription))}
              </Typography.Paragraph>
            </View>
          ) : null}
          {onManageSubscriptions ? (
            <Button
              disabled={busy !== null}
              label="mobile.billing.manage"
              variant="tertiary"
              onPress={onManageSubscriptions}
            />
          ) : null}
        </View>
        {stage === 'email' ? (
          <>
            <Text localize={false} style={styles.hint}>
              {translate(locale, 'mobile.account.delete.type_email', { email })}
            </Text>
            <Field
              keyboardType="email-address"
              onChangeText={setTypedEmail}
              placeholder="mobile.account.delete.email_placeholder"
              value={typedEmail}
            />
            <Button
              disabled={!emailMatches || busy !== null}
              label="mobile.account.delete.send_code"
              loading={busy === 'send'}
              onPress={() => void send()}
            />
          </>
        ) : (
          <>
            {/*
             * The verification code is from HeroUI `InputOTP` (6 grids, 3+3), with the same layout as the desktop deletion function; it can be directly placed at the bottom of the page for `primary`.
             * Replace the screen reading with the "6-digit verification code" in the interface language. The default setting in HeroUI is fixed English.
             */}
            <View style={styles.otp}>
              <InputOTP
                isInvalid={error !== null}
                maxLength={6}
                onChange={(text) => setCode(digits(text).slice(0, 6))}
                // Adopt the same rules as the original input box: remove non-digits and take the first 6 digits (HeroUI only recognizes exactly 6 consecutive digits).
                pasteTransformer={digits}
                textInputProps={{
                  accessibilityLabel: translate(locale, '6 位验证码'),
                  autoFocus: true,
                  keyboardType: 'number-pad',
                  ...OTP_INPUT_PLATFORM_PROPS,
                }}
                value={code}
              >
                <InputOTP.Group>
                  <InputOTP.Slot index={0} />
                  <InputOTP.Slot index={1} />
                  <InputOTP.Slot index={2} />
                </InputOTP.Group>
                <InputOTP.Separator />
                <InputOTP.Group>
                  <InputOTP.Slot index={3} />
                  <InputOTP.Slot index={4} />
                  <InputOTP.Slot index={5} />
                </InputOTP.Group>
              </InputOTP>
            </View>
            <Button
              disabled={code.length !== 6 || busy !== null}
              label={busy === 'delete' ? '正在删除…' : 'mobile.account.delete.confirm'}
              loading={busy === 'delete'}
              onPress={() => void confirm()}
              variant="danger"
            />
          </>
        )}
        {error ? <ErrorText center>{error}</ErrorText> : null}
        <View style={[styles.actions, stage === 'email' && styles.actionsSingle]}>
          <Button disabled={busy !== null} label="取消" onPress={onCancel} variant="ghost" />
          {stage === 'code' ? (
            <Button
              disabled={seconds > 0 || busy !== null}
              label={seconds > 0 ? translate(locale, '{seconds}s 后重发', { seconds }) : '重新发送'}
              loading={busy === 'send'}
              onPress={() => void send()}
              variant="ghost"
            />
          ) : null}
        </View>
      </View>
    </Screen>
  );
}

const digits = (text: string): string => text.replace(/\D/g, '');

/** Same normalization as the server: removing leading and trailing spaces, ignoring case. */
function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    subscription: { backgroundColor: theme.surface, padding: 16, borderRadius: 14, gap: 8 },
    hero: { alignItems: 'center', marginTop: 12 },
    markWrap: {
      width: 88,
      height: 88,
      borderRadius: 24,
      backgroundColor: theme.surfaceSecondary,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 22,
    },
    // Note: The text of the HeroUI `body` level faded color text (16/28) is taken.
    body: { marginTop: 10, maxWidth: 330 },
    form: { gap: 13, marginTop: 30 },
    hint: { fontSize: 14, lineHeight: 20, color: theme.muted, textAlign: 'center' },
    otp: { alignItems: 'center' },
    actions: { flexDirection: 'row', justifyContent: 'space-between' },
    actionsSingle: { justifyContent: 'center' },
  });
