import { useEffect, useRef, useState, type ReactNode } from 'react';

import {
  Button,
  FieldError,
  Input,
  InputOTP,
  REGEXP_ONLY_DIGITS,
  Spinner,
  TextField,
} from '@heroui/react';

import { localizeAlertMessage } from '../../shared/alert-bubble.js';
import { bridge } from '../../shared/bridge.js';
import { Modal, ModalBody, ModalFooter } from '../../shared/modal.js';
import { TrashIcon } from '../../shared/icons.js';
import { useDesktopLocalization } from '../../shared/i18n.js';
import { localizedBillingUrl } from '../../../shared/billing-url.js';

type Stage = 'email' | 'code';

/**
 * Double confirmation for account deletion.
 *
 * The first step is to manually enter the account email: only to prevent accidental operations. The comparison is completed locally, and no data is sent over the wire.
 * The second step is to send the verification code to the account email (reusable login verification code): Without it, the server will not delete any data.
 * So this layer is not just interface decoration—skipping this window won't delete the number.
 *
 * The challenge token remains in the main process. Here, only the email and verification code entered by the user are processed.
 * The layout is in md size for HeroUI `Modal`, not filling the entire window: the title changes with each step, and the "Cancel" button and danger actions are right-aligned at the bottom.
 * Captcha takes 6 grids of 3+3 from HeroUI `InputOTP`.
 */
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
  const [typedEmail, setTypedEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const emailMatches = normalizeEmail(typedEmail) === normalizeEmail(accountEmail);

  useEffect(() => {
    (stage === 'email' ? emailRef : codeRef).current?.focus();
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
    if (busy || !emailMatches) return;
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
    if (busy || code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      // The main process completes local clearing and returns to login when successful. This window will then close and there will be no transition to another window.
      const result = await bridge().auth.deleteAccount(code);
      if (!result.ok) {
        setBusy(false);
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
      icon={{ glyph: <TrashIcon size={20} />, status: 'danger' }}
      title={emailStage ? '永久删除账户？' : '输入验证码'}
      description={
        emailStage
          ? '这会删除账户、全部会话与服务端用量记录，同时清空这台电脑上的历史和词典。此操作无法撤销。'
          : t('account.delete_code_sent', { email: accountEmail })
      }
      isDismissable={!busy}
      onClose={onClose}
    >
      <ModalBody>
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
        {emailStage ? (
          <>
            <p className="text-sm text-muted">
              {t('account.delete_type_email', { email: accountEmail })}
            </p>
            {/* Fields are placed on the surface of the pop-up window, with a secondary gray background. */}
            <TextField
              aria-label="账户邮箱"
              type="email"
              variant="secondary"
              fullWidth
              isDisabled={busy}
              isInvalid={error !== null}
              value={typedEmail}
              onChange={setTypedEmail}
              className="mt-3"
            >
              <Input
                ref={emailRef}
                autoComplete="off"
                spellCheck={false}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void sendCode();
                }}
              />
              {error ? (
                <div role="alert">
                  <FieldError className="mt-1">{error}</FieldError>
                </div>
              ) : null}
            </TextField>
          </>
        ) : (
          <>
            {/* The outer TextField only provides validation and error context for the field ( isomorphic to the email step), and the input itself is HeroUI InputOTP. */}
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
                  if (event.key === 'Enter') void confirm();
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
      </ModalBody>

      {/* Align the HeroUI Modal footer to the right: Cancel the tertiary action, set the action to danger; in the submission, use the pending circle icon provided by the button. */}
      <ModalFooter>
        <Button variant="tertiary" isDisabled={busy} onPress={onClose}>
          取消
        </Button>
        <Button
          variant="danger"
          isPending={busy}
          isDisabled={emailStage ? !emailMatches : code.length !== 6}
          onPress={() => void (emailStage ? sendCode() : confirm())}
        >
          {({ isPending }) => (
            <>
              {isPending ? <Spinner color="current" size="sm" /> : null}
              {emailStage ? '发送验证码' : isPending ? '正在删除…' : '永久删除'}
            </>
          )}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

/** Same normalization as the server: removing leading and trailing spaces, ignoring case. */
function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}
