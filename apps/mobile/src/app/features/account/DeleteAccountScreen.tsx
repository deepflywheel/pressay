import {
  deletionChoices,
  deletionCopy,
  type DeletionAuthResponse,
  type DeletionMethod,
} from '@pressay/contracts';
import React, { useEffect, useMemo, useState } from 'react';
import googleMark from '../../../assets/google-g.png';
import { Icon } from '../../../ui/Icon';
import { Image, StyleSheet, View } from 'react-native';
import { InputOTP, Typography } from 'heroui-native';
import type { BillingAccountView } from '@pressay/contracts';

import { useApp } from '../../AppProvider';
import { clientActionOf, userFacingErrorKey } from '../../../services/api-error';
import { Button, ErrorText, Heading, PageHeader, Screen } from '../../../ui/primitives';
import { useTheme, type Theme } from '../../../ui/theme';
import { Text, translate, useLocale } from '../../../ui/i18n';
import { OTP_INPUT_PLATFORM_PROPS } from '../../../ui/otp-input';
import { storeRenewalCopyKey, websiteRenewalCopyKey } from '../../../ui/billing-copy';

type Stage = 'email' | 'code' | 'confirmed';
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
  const { verifyDeletion, requestAccountDeletionCode, removeAccount } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [stage, setStage] = useState<Stage>('email');

  const [code, setCode] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState<'send' | 'verify' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copy = deletionCopy(locale);
  const [options, setOptions] = useState<Extract<DeletionAuthResponse, { kind: 'options' }> | null>(
    null,
  );
  const [other, setOther] = useState(false);
  const [proof, setProof] = useState('');
  const [reload, retry] = useState(0);
  const { visible, canSwitch } = options
    ? deletionChoices(options, other)
    : { visible: [], canSwitch: false };
  useEffect(() => {
    let live = true;
    void verifyDeletion('options')
      .then((result) => {
        if (live) {
          if (result?.kind === 'options') setOptions(result);
          else setError(copy.failed);
        }
      })
      .catch(() => {
        if (live) setError(copy.failed);
      });
    return () => {
      live = false;
    };
  }, [reload, copy.failed, verifyDeletion]);
  useEffect(() => {
    if (!proof) return;
    const timer = setTimeout(() => {
      setProof('');
      setStage('email');
      setError(copy.expired);
    }, 300000);
    return () => clearTimeout(timer);
  }, [proof, copy.expired]);
  const verify = async (method: DeletionMethod) => {
    if (busy) return;
    setBusy('verify');
    setError(null);
    try {
      const result = await verifyDeletion(method, code);
      if (result?.kind === 'verified') {
        setProof(result.proof);
        setCode('');
        setStage('confirmed');
      } else {
        setError(result?.kind === 'mismatch' ? copy.mismatch : copy.failed);
        setCode('');
      }
    } catch (e) {
      if (clientActionOf(e) === 'restart_flow') {
        setStage('email');
        setSeconds(0);
      }
      setError(
        method === 'email_otp'
          ? translate(locale, userFacingErrorKey(e, '验证码发送失败，请稍后重试'))
          : copy.failed,
      );
      setCode('');
    } finally {
      setBusy(null);
    }
  };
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
      await removeAccount(proof);
    } catch (caught) {
      setCode('');
      // Challenge expired (expired, exhausted five attempts, or process interrupted): Go back to issuing the code. The entered email address is retained, just issue another one.
      if (clientActionOf(caught) === 'restart_flow') {
        setStage('email');
        setProof('');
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
        {stage !== 'code' ? (
          <View style={styles.markWrap}>
            <Icon name="trash" color={theme.danger} size={28} />
          </View>
        ) : null}
        <Heading align="center" type="h3">
          {proof
            ? copy.confirm
            : stage === 'email'
              ? copy.title
              : 'mobile.account.delete.code_title'}
        </Heading>
        {/* The verification code sentence contains the account email. After translating this entire sentence here, it is displayed as it is without further translation by Text. */}
        <Typography.Paragraph align="center" color="muted" style={styles.body}>
          {stage === 'email'
            ? email
            : proof
              ? copy.confirmed +
                ' · ' +
                email +
                '\n' +
                translate(
                  locale,
                  '这会删除账户、登录状态和服务端用量记录。本机历史与词典也会在完成后清空，且无法恢复。',
                )
              : translate(locale, 'mobile.account.delete.code_sent', { email })}
        </Typography.Paragraph>
      </View>

      <View style={styles.form}>
        {proof ? (
          <>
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
            <Button
              label={copy.remove}
              disabled={!!busy}
              loading={busy === 'delete'}
              onPress={() => void confirm()}
              variant="danger"
            />
          </>
        ) : stage === 'email' ? (
          <>
            <Text localize={false} style={styles.hint}>
              {busy === 'verify'
                ? copy.waiting
                : visible.length === 1 && visible[0] === 'email_otp'
                  ? copy.email
                  : copy.intro}
            </Text>
            {!options && error ? (
              <Button
                label={copy.verify}
                onPress={() => {
                  setError(null);
                  retry((n) => n + 1);
                }}
              />
            ) : null}
            {visible.map((m) => (
              <Button
                key={m}
                icon={
                  m === 'apple' ? (
                    <Icon
                      color={visible.length === 1 ? theme.surface : theme.foreground}
                      name="apple"
                    />
                  ) : m === 'google' ? (
                    <Image source={googleMark} style={{ width: 20, height: 20 }} />
                  ) : undefined
                }
                label={copy.label(m)}
                variant={visible.length === 1 ? 'primary' : 'outline'}
                disabled={!!busy || (m === 'email_otp' && seconds > 0)}
                onPress={() => void (m === 'email_otp' ? send() : verify(m))}
              />
            ))}
            {canSwitch ? (
              <Button
                variant="ghost"
                label={other ? copy.back : copy.other}
                disabled={!!busy}
                onPress={() => {
                  setOther(!other);
                  setError(null);
                }}
              />
            ) : null}
          </>
        ) : (
          <>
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
              label={copy.verify}
              loading={busy === 'verify'}
              onPress={() => void verify('email_otp')}
            />
          </>
        )}
        {error ? <ErrorText center>{error}</ErrorText> : null}
        <View style={[styles.actions, stage !== 'code' && styles.actionsSingle]}>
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

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    subscription: { backgroundColor: theme.surface, padding: 16, borderRadius: 19, gap: 8 },
    hero: { alignItems: 'center', marginTop: 12 },
    markWrap: {
      width: 60,
      height: 60,
      borderRadius: 30,
      backgroundColor: theme.surface,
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
