import {
  CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA,
  LEGAL_VERSION,
  PRIVACY_VERSION,
  type LegalAcceptance,
} from '@pressay/contracts';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { Input, InputOTP, Separator } from 'heroui-native';

import googleMark from '../../assets/google-g.png';
import { useApp } from '../AppProvider';
import { mobileRuntime } from '../../native/mobile-runtime';
import { deleteSession, requestEmailOtp, signInWithEmail } from '../../services/api-client';
import { NoResponseError, clientActionOf, userFacingErrorKey } from '../../services/api-error';
import { abandonBrowserLogin, signInWithWebsite } from '../../services/browser-login';
import { checkForMobileUpdate } from '../../ui/check-for-mobile-update';
import { Icon } from '../../ui/Icon';
import { OTP_INPUT_PLATFORM_PROPS } from '../../ui/otp-input';
import { BrandMark, Button, ErrorText, Heading, Screen, TextLink } from '../../ui/primitives';
import { useTheme, type Theme } from '../../ui/theme';
import { localizedWebUrl, Text, translate, useLocale } from '../../ui/i18n';

type Pending = 'google' | 'apple' | 'send' | 'verify';
const digits = (value: string) => value.replace(/\D/gu, '');

export function AuthScreen(): React.JSX.Element {
  const { dispatch } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [busy, setBusy] = useState<Pending | null>(null);
  const inFlight = useRef<Pending | null>(null);
  const generation = useRef(0);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const emailError = emailInvalid ? translate(locale, 'mobile.auth.invalid_email') : undefined;
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState<{
    address: string;
    token: string;
    legal: LegalAcceptance;
  } | null>(null);
  const [code, setCode] = useState('');

  useEffect(
    () => () => {
      generation.current++;
      inFlight.current = null;
      abandonBrowserLogin();
    },
    [],
  );

  const run = async (operation: Pending, work: (isCurrent: () => boolean) => Promise<void>) => {
    if (inFlight.current) return;
    const current = ++generation.current;
    const isCurrent = () => generation.current === current;
    inFlight.current = operation;
    setBusy(operation);
    setError(null);
    setEmailInvalid(false);
    try {
      await work(isCurrent);
    } catch (failure) {
      if (!isCurrent()) return;
      const action = clientActionOf(failure);
      if (operation === 'verify' && action === 'restart_flow') changeEmail();
      if (operation === 'verify' && action === 'fix_input') setCode('');
      const fallback =
        failure instanceof NoResponseError ? 'mobile.auth.no_response' : '登录未完成，请重试。';
      const message =
        operation === 'send' || operation === 'verify'
          ? userFacingErrorKey(failure, fallback)
          : fallback;
      setError(translate(locale, message));
    } finally {
      if (isCurrent()) {
        inFlight.current = null;
        setBusy(null);
      }
    }
  };

  const signIn = (method: 'google' | 'apple') =>
    run(method, async (isCurrent) => {
      const outcome = await signInWithWebsite(method, locale);
      if (outcome.kind !== 'signed-in') return;
      if (!isCurrent()) {
        await deleteSession(outcome.result.session.accessToken).catch(() => undefined);
        return;
      }
      dispatch({ type: 'signed-in', session: outcome.result.session, user: outcome.result.user });
    });

  const requestCode = () =>
    run('send', async (isCurrent) => {
      const request = CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA.safeParse({
        body: { email, locale },
      });
      if (!request.success) {
        setEmailInvalid(true);
        return;
      }
      const address = request.data.body.email;
      const result = await requestEmailOtp(address, locale);
      if (isCurrent())
        setChallenge({
          address,
          token: result.challengeToken,
          legal: { termsVersion: LEGAL_VERSION, privacyVersion: PRIVACY_VERSION, locale },
        });
    });

  const verifyCode = () => {
    if (!challenge || code.length !== 6) return;
    void run('verify', async (isCurrent) => {
      const result = await signInWithEmail(challenge.token, code, challenge.legal);
      if (!isCurrent()) {
        await deleteSession(result.session.accessToken).catch(() => undefined);
        return;
      }
      dispatch({ type: 'signed-in', session: result.session, user: result.user });
    });
  };

  const changeEmail = () => {
    setChallenge(null);
    setCode('');
    setError(null);
  };

  const openLegal = (path: '/terms' | '/privacy') =>
    void mobileRuntime.openUrl(localizedWebUrl(locale, path));

  return (
    <Screen backdrop style={styles.screen}>
      <View style={[styles.content, challenge && styles.challengeContent]}>
        <View style={styles.hero}>
          {!challenge && (
            <View style={styles.signature}>
              {[0, 1].map((side) => (
                <View key={side} style={styles.wave}>
                  {[4, 7, 12, 8, 15, 18, 9, 13, 6, 3].map((height) => (
                    <View key={height} style={[styles.bar, { height }]} />
                  ))}
                </View>
              ))}
              <View style={styles.mark}>
                <BrandMark size={52} />
              </View>
            </View>
          )}
          <Heading align="center" type="h4">
            {challenge ? 'mobile.auth.code_title' : 'mobile.auth.title'}
          </Heading>
          {challenge && (
            <Text localize={false} style={styles.recipient}>
              {translate(locale, 'mobile.auth.sent', { email: challenge.address })}
            </Text>
          )}
        </View>
        {challenge ? (
          <View style={styles.form}>
            <View style={styles.otp}>
              <InputOTP
                maxLength={6}
                onChange={(value) => {
                  setCode(digits(value).slice(0, 6));
                  setError(null);
                }}
                pasteTransformer={digits}
                value={code}
                textInputProps={{
                  accessibilityLabel: translate(locale, '6 位验证码'),
                  autoComplete: 'one-time-code',
                  autoFocus: true,
                  keyboardType: 'number-pad',
                  ...OTP_INPUT_PLATFORM_PROPS,
                }}
              >
                <InputOTP.Group>
                  {[0, 1, 2].map((index) => (
                    <InputOTP.Slot key={index} index={index} />
                  ))}
                </InputOTP.Group>
                <InputOTP.Separator />
                <InputOTP.Group>
                  {[3, 4, 5].map((index) => (
                    <InputOTP.Slot key={index} index={index} />
                  ))}
                </InputOTP.Group>
              </InputOTP>
            </View>
            {error && <ErrorText center>{error}</ErrorText>}
            <Button
              label="mobile.auth.verify"
              loading={busy === 'verify'}
              disabled={busy !== null || code.length !== 6}
              onPress={verifyCode}
            />
            <Button
              label="mobile.auth.change_email"
              variant="ghost"
              disabled={busy !== null}
              onPress={changeEmail}
            />
          </View>
        ) : (
          <View style={styles.form}>
            <View style={styles.field}>
              <Text style={styles.label}>mobile.auth.email</Text>
              <Input
                accessibilityLabel={translate(locale, 'mobile.auth.email')}
                accessibilityHint={emailError}
                isInvalid={emailInvalid}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                keyboardType="email-address"
                maxLength={320}
                placeholder="name@example.com"
                returnKeyType="go"
                variant="primary"
                value={email}
                onChangeText={(value) => {
                  setEmail(value);
                  setEmailInvalid(false);
                  setError(null);
                }}
                onSubmitEditing={() => void requestCode()}
                isDisabled={busy !== null}
              />
              {emailError && <ErrorText>{emailError}</ErrorText>}
            </View>
            <Button
              label="mobile.auth.send"
              loading={busy === 'send'}
              disabled={busy !== null}
              onPress={() => void requestCode()}
            />
            <View
              style={styles.divider}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <View style={styles.dividerLine}>
                <Separator />
              </View>
              <Text style={styles.dividerText}>mobile.auth.or</Text>
              <View style={styles.dividerLine}>
                <Separator />
              </View>
            </View>
            <View style={styles.providers}>
              <Button
                disabled={busy !== null}
                icon={<Image source={googleMark} style={styles.methodIcon} />}
                label="Google"
                accessibilityLabel="使用 Google 登录"
                loading={busy === 'google'}
                onPress={() => void signIn('google')}
                variant="secondary"
                style={styles.provider}
              />
              <Button
                disabled={busy !== null}
                icon={<Icon color={theme.foreground} name="apple" />}
                label="Apple"
                accessibilityLabel="mobile.auth.apple"
                loading={busy === 'apple'}
                onPress={() => void signIn('apple')}
                variant="secondary"
                style={styles.provider}
              />
            </View>
            {error && <ErrorText center>{error}</ErrorText>}
          </View>
        )}
      </View>
      {!challenge && (
        <View style={styles.footer}>
          <TextLink
            label="mobile.update.check"
            onPress={checkForMobileUpdate}
            size="sm"
            labelStyle={styles.updateLabel}
          />
          <View style={styles.terms}>
            <Text
              localize={false}
              style={styles.termsText}
            >{`${translate(locale, 'mobile.auth.consent')} `}</Text>
            <TextLink label="服务条款" onPress={() => openLegal('/terms')} size="sm" />
            <Text localize={false} style={styles.termsText}>{` ${translate(locale, '和')} `}</Text>
            <TextLink label="隐私政策" onPress={() => openLegal('/privacy')} size="sm" />
          </View>
        </View>
      )}
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { paddingHorizontal: 24, paddingBottom: 24 },
    content: { flexGrow: 1, justifyContent: 'center', paddingTop: 24, paddingBottom: 44, gap: 34 },
    challengeContent: { justifyContent: 'flex-start', paddingTop: 80, paddingBottom: 24 },
    hero: { alignItems: 'center', gap: 12 },
    signature: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 78,
      height: 56,
    },
    wave: { flexDirection: 'row', gap: 3, alignItems: 'center' },
    bar: { width: 3, borderRadius: 2, backgroundColor: theme.accent },
    mark: { position: 'absolute' },
    form: { gap: 16 },
    field: { gap: 6 },
    label: { fontSize: 16, fontWeight: '500', color: theme.foreground },
    recipient: { fontSize: 14, textAlign: 'center', color: theme.muted },
    otp: { alignItems: 'center' },
    divider: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    dividerLine: { flex: 1 },
    dividerText: { fontSize: 14, color: theme.muted },
    providers: { flexDirection: 'row', gap: 10 },
    provider: { flex: 1 },
    methodIcon: { width: 20, height: 20 },
    footer: { alignItems: 'center', gap: 8 },
    updateLabel: { fontWeight: '400' },
    terms: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      alignItems: 'center',
    },
    termsText: { fontSize: 14, lineHeight: 20, color: theme.muted },
  });
