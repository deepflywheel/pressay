import {
  deletionChoices,
  deletionCopy,
  type DeletionAuthResponse,
  type DeletionMethod,
} from '@pressay/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Button, FieldError, InputOTP, REGEXP_ONLY_DIGITS, TextField } from '@heroui/react';

import { localizeAlertMessage } from '../../shared/alert-bubble.js';
import { bridge } from '../../shared/bridge.js';
import { Modal, ModalBody, ModalFooter } from '../../shared/modal.js';
import { GoogleMark } from '../../shared/sign-in.js';
import { AppleIcon, EnvelopeIcon, UserIcon, TrashIcon } from '../../shared/icons.js';
import { useDesktopLocalization } from '../../shared/i18n.js';
import { localizedBillingUrl } from '../../../shared/billing-url.js';

type Stage = 'email' | 'code' | 'confirmed';
export function DeleteAccountDialog({
  accountEmail,
  onClose,
}: {
  accountEmail: string;
  onClose: () => void;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const billingUrl = localizedBillingUrl(locale, 'billing');
  const [stage, setStage] = useState<Stage>('email');

  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);

  const codeRef = useRef<HTMLInputElement>(null);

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
    void bridge()
      .auth.deletionAuth('options')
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
      void bridge().auth.deletionAuth('cancel');
    };
  }, [reload, copy.failed]);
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
    setBusy(true);
    setError(null);
    try {
      const result = await bridge().auth.deletionAuth(method, code);
      if (result?.kind === 'verified') {
        setProof(result.proof);
        setCode('');
        setStage('confirmed');
      } else {
        setError(result?.kind === 'mismatch' ? copy.mismatch : copy.failed);
        setCode('');
      }
    } catch {
      setError(copy.failed);
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (stage === 'code') codeRef.current?.focus();
  }, [stage]);
  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setInterval(
      () => setResendIn((current) => Math.max(0, current - 1)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [resendIn]);

  const sendCode = async (): Promise<void> => {
    if (busy || resendIn > 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await bridge().auth.requestDeletionCode();
      if (!result.ok) {
        setError(
          ['error.request', 'error.network', 'error.unavailable'].includes(result.message.key)
            ? t('account.delete_code_failed')
            : localizeAlertMessage(locale, t, result.message),
        );
        return;
      }
      setStage('code');
      setCode('');
      setResendIn(result.resendAfterSeconds);
    } catch {
      setError(t('account.delete_code_failed'));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (): Promise<void> => {
    if (busy || !proof) return;
    setBusy(true);
    setError(null);
    try {
      // The main process completes local clearing and returns to login when successful. This window will then close and there will be no transition to another window.
      const result = await bridge().auth.deleteAccount(proof);
      if (!result.ok) {
        setBusy(false);
        if (result.message.key === 'error.otp_expired') {
          setProof('');
          setStage('email');
        }
        setCode('');
        setError(
          ['error.request', 'error.network', 'error.unavailable'].includes(result.message.key)
            ? t('account.delete_failed')
            : localizeAlertMessage(locale, t, result.message),
        );
      }
    } catch {
      // When IPC exceptions reach here, the button should not remain stuck in "Deleting..." forever: exit the busy state and provide a visible error message.
      setBusy(false);
      setError(t('account.delete_failed'));
    }
  };

  const emailStage = stage === 'email';

  return (
    <Modal
      open
      testId="delete-account-dialog"
      size="md"
      icon={{
        glyph: proof ? <TrashIcon size={20} /> : <UserIcon size={20} />,
        status: proof ? 'danger' : 'neutral',
      }}
      title={proof ? copy.confirm : emailStage ? copy.title : '输入验证码'}
      description={
        proof
          ? copy.confirmed + ' · ' + accountEmail
          : emailStage
            ? accountEmail
            : t('account.delete_code_sent', { email: accountEmail })
      }
      isDismissable={!busy || emailStage}
      onClose={onClose}
    >
      <ModalBody>
        {proof ? (
          <>
            <p className="mb-3 text-sm">
              这会删除账户、全部会话与服务端用量记录，同时清空这台电脑上的历史和词典。此操作无法撤销。
            </p>
            <p className="mb-3 text-sm text-muted">{t('account.delete_billing')}</p>
            {billingUrl ? (
              <Button
                variant="tertiary"
                size="sm"
                isDisabled={busy}
                onPress={() => void bridge().app.openExternal(billingUrl)}
              >
                {t('account.billing')}
              </Button>
            ) : null}
          </>
        ) : emailStage ? (
          <div className="flex flex-col gap-3 text-center">
            <p className="text-sm text-muted">
              {busy
                ? copy.waiting
                : visible.length === 1 && visible[0] === 'email_otp'
                  ? copy.email
                  : copy.intro}
            </p>
            {!options && error ? (
              <Button
                onPress={() => {
                  setError(null);
                  retry((n) => n + 1);
                }}
              >
                {copy.verify}
              </Button>
            ) : null}
            {visible.map((m) => (
              <Button
                key={m}
                fullWidth
                variant={visible.length === 1 ? 'primary' : 'secondary'}
                isDisabled={busy || (m === 'email_otp' && resendIn > 0)}
                onPress={() => void (m === 'email_otp' ? sendCode() : verify(m))}
              >
                {m === 'apple' ? (
                  <AppleIcon size={20} />
                ) : m === 'google' ? (
                  <GoogleMark />
                ) : (
                  <EnvelopeIcon size={20} />
                )}
                {copy.label(m)}
              </Button>
            ))}
            {canSwitch ? (
              <Button
                variant="ghost"
                isDisabled={busy}
                onPress={() => {
                  setOther(!other);
                  setError(null);
                }}
              >
                {other ? copy.back : copy.other}
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <TextField
              aria-label="六位验证码"
              isInvalid={error !== null}
              isDisabled={busy}
              fullWidth
            >
              <InputOTP
                ref={codeRef}
                variant="secondary"
                aria-label="六位验证码"
                maxLength={6}
                pattern={REGEXP_ONLY_DIGITS}
                autoComplete="one-time-code"
                inputMode="numeric"
                pushPasswordManagerStrategy="none"
                isDisabled={busy}
                isInvalid={error !== null}
                value={code}
                onChange={(next) => setCode(next.replace(/\D/g, '').slice(0, 6))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && code.length === 6) {
                    event.preventDefault();
                    void verify('email_otp');
                  }
                }}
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
              {error ? (
                <div role="alert">
                  <FieldError className="mt-1">{error}</FieldError>
                </div>
              ) : null}
            </TextField>
            <Button
              variant="ghost"
              size="sm"
              className="mt-2 -ml-3 self-start"
              isDisabled={busy || resendIn > 0}
              onPress={() => void sendCode()}
            >
              {resendIn > 0 ? t('auth.resend_after', { count: resendIn }) : '重新发送'}
            </Button>
          </>
        )}
        {stage !== 'code' && error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
      </ModalBody>

      {/* Align the HeroUI Modal footer to the right: Cancel the tertiary action, set the action to danger; in the submission, use the pending circle icon provided by the button. */}
      <ModalFooter>
        <Button variant="tertiary" isDisabled={busy && !emailStage} onPress={onClose}>
          取消
        </Button>
        {!emailStage ? (
          <Button
            variant={proof ? 'danger' : 'primary'}
            isPending={busy}
            isDisabled={busy || (!proof && code.length !== 6)}
            onPress={() => void (proof ? confirm() : verify('email_otp'))}
          >
            {proof ? copy.remove : copy.verify}
          </Button>
        ) : null}
      </ModalFooter>
    </Modal>
  );
}
