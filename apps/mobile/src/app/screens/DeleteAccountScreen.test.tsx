import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingAccountView } from '@pressay/contracts';

const probes = vi.hoisted(() => ({
  requestAccountDeletionCode: vi.fn(),
  removeAccount: vi.fn(),
  onCancel: vi.fn(),
}));

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) =>
    ReactModule.forwardRef((props: Record<string, unknown>, ref) =>
      ReactModule.createElement(name, { ...props, ref }, props['children'] as React.ReactNode),
    );
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Image: host('Image'),
    Modal: host('Modal'),
    Platform: { OS: 'ios' },
    Pressable: host('Pressable'),
    SafeAreaView: host('SafeAreaView'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) =>
        Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean)),
      hairlineWidth: 1,
    },
    useColorScheme: () => 'light',
  };
});
// The HeroUI Native component and its bottom panel rely on Reanimated and gesture native modules. In the test case, a RN host proxy with the same semantics is used instead.
vi.mock('heroui-native', () => import('../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../test-support/safe-area-context'));
vi.mock('../../ui/KeyboardInsetView', () => import('../../test-support/keyboard-inset'));
vi.mock('../AppProvider', () => ({
  useApp: () => ({
    requestAccountDeletionCode: probes.requestAccountDeletionCode,
    removeAccount: probes.removeAccount,
  }),
}));

import { ApiError } from '../../services/api-error';
import { LocaleProvider } from '../../ui/i18n';
import { DeleteAccountScreen } from './DeleteAccountScreen';

const ACCOUNT_EMAIL = 'User@Example.com';

function button(root: ReactTestInstance, label: string): ReactTestInstance {
  const found = root
    .findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === 'button',
    )
    .find((candidate) => candidate.props.accessibilityLabel === label);
  if (!found) throw new Error(`找不到按钮：${label}`);
  return found;
}

function hasButton(root: ReactTestInstance, label: string): boolean {
  return (
    root.findAll(
      (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label,
    ).length > 0
  );
}

/** Extract the host TextInput (rather than the Field or InputOTP component itself): The placeholder text and screen reader names are the values after translation, located on the host. */
function input(
  root: ReactTestInstance,
  keyboardType: 'email-address' | 'number-pad',
): ReactTestInstance {
  return root.find(
    (node) => String(node.type) === 'TextInput' && node.props.keyboardType === keyboardType,
  );
}

function texts(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => React.Children.toArray(node.props.children as React.ReactNode))
    .filter((child): child is string => typeof child === 'string');
}

function render(billingAccount?: BillingAccountView): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <LocaleProvider locale="en-US">
        <DeleteAccountScreen
          email={ACCOUNT_EMAIL}
          billingAccount={billingAccount}
          onCancel={probes.onCancel}
        />
      </LocaleProvider>,
    );
  });
  return renderer;
}

async function press(target: ReactTestInstance): Promise<void> {
  await act(async () => {
    target.props.onPress();
    await Promise.resolve();
  });
}

/** Completed the first step: manually entered the account email and verification code, stopped at the verification code step. */
async function reachCodeStage(renderer: ReactTestRenderer): Promise<void> {
  act(() => input(renderer.root, 'email-address').props.onChangeText(ACCOUNT_EMAIL));
  await press(button(renderer.root, 'Send code'));
}

beforeEach(() => {
  probes.requestAccountDeletionCode.mockReset();
  probes.removeAccount.mockReset();
  probes.onCancel.mockReset();
  probes.requestAccountDeletionCode.mockResolvedValue({ resendAfterSeconds: 60 });
  probes.removeAccount.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('DeleteAccountScreen 双重确认', () => {
  it('删除前显示已知商店的续扣状态，且不阻止用户立即发起删除', () => {
    const renderer = render({
      entitlement: { source: 'free', paidThrough: null },
      subscription: null,
      availability: 'available',
      actions: [],
      purchasableOfferIds: [],
      switchableOfferIds: [],
      storeSubscriptions: [
        {
          id: 'a',
          provider: 'apple',
          productId: 'monthly',
          basePlanId: null,
          interval: 'month',
          status: 'active',
          autoRenews: true,
          accessExpiresAt: null,
          managementUrl: null,
          canSwitchInterval: false,
        },
        {
          id: 'g',
          provider: 'google_play',
          productId: 'pro',
          basePlanId: 'annual',
          interval: 'year',
          status: 'ended',
          autoRenews: false,
          accessExpiresAt: null,
          managementUrl: null,
          canSwitchInterval: false,
        },
      ],
    });

    expect(texts(renderer.root)).toEqual(
      expect.arrayContaining([
        'Apple App Store',
        'Google Play',
        'Auto-renewal is on.',
        'Auto-renewal is off.',
      ]),
    );
    act(() => input(renderer.root, 'email-address').props.onChangeText(ACCOUNT_EMAIL));

    expect(button(renderer.root, 'Send code').props.disabled).toBe(false);
    act(() => renderer.unmount());
  });
  it('邮箱去首尾空白、忽略大小写后一致才可发码；验证码满 6 位才可永久删除', async () => {
    const renderer = render();

    expect(texts(renderer.root)).toContain('Permanently delete account?');
    expect(texts(renderer.root)).toContain(
      `To continue, type your account email ${ACCOUNT_EMAIL}.`,
    );
    const email = input(renderer.root, 'email-address');

    expect(email.props.placeholder).toBe('Account email');
    expect(button(renderer.root, 'Send code').props.disabled).toBe(true);
    act(() => email.props.onChangeText('user@example.co'));

    expect(button(renderer.root, 'Send code').props.disabled).toBe(true);
    act(() => email.props.onChangeText('  USER@example.COM  '));

    expect(button(renderer.root, 'Send code').props.disabled).toBe(false);

    await press(button(renderer.root, 'Send code'));
    // Email comparison only locally: the code action does not include any email.
    expect(probes.requestAccountDeletionCode).toHaveBeenCalledWith();

    expect(texts(renderer.root)).toContain('Enter the verification code');
    expect(texts(renderer.root)).toContain(
      `We sent a verification code to ${ACCOUNT_EMAIL}. Enter it to permanently delete your account.`,
    );
    const code = input(renderer.root, 'number-pad');
    // Verification code is HeroUI InputOTP: The screen reading name is provided according to the interface language, without using the English provided by the component; it is no longer an ordinary input box with placeholder text.
    expect(code.props.accessibilityLabel).toBe('6-digit verification code');
    expect(code.props.placeholder).toBeUndefined();
    act(() => code.props.onChangeText('12a34'));

    expect(button(renderer.root, 'Delete permanently').props.disabled).toBe(true);
    act(() => code.props.onChangeText('12a34b567'));

    expect(input(renderer.root, 'number-pad').props.value).toBe('123456');
    expect(button(renderer.root, 'Delete permanently').props.disabled).toBe(false);

    await press(button(renderer.root, 'Delete permanently'));

    expect(probes.removeAccount).toHaveBeenCalledWith('123456');
  });

  it('验证码错误：留在验证码步骤、清空输入并给出可行动的错误', async () => {
    probes.removeAccount.mockRejectedValue(new ApiError('bad code', 400, 'otp_invalid'));
    const renderer = render();
    await reachCodeStage(renderer);
    act(() => input(renderer.root, 'number-pad').props.onChangeText('111111'));
    await press(button(renderer.root, 'Delete permanently'));

    expect(texts(renderer.root)).toContain('Invalid verification code');
    expect(input(renderer.root, 'number-pad').props.value).toBe('');
    expect(texts(renderer.root)).toContain('Enter the verification code');
  });

  it('挑战已失效：回到发码步骤，邮箱保留，可立即重新发码', async () => {
    probes.removeAccount.mockRejectedValue(new ApiError('expired', 400, 'otp_expired'));
    const renderer = render();
    await reachCodeStage(renderer);
    act(() => input(renderer.root, 'number-pad').props.onChangeText('123456'));
    await press(button(renderer.root, 'Delete permanently'));

    expect(texts(renderer.root)).toContain('This code expired. Request a new one.');
    expect(input(renderer.root, 'email-address').props.value).toBe(ACCOUNT_EMAIL);
    expect(button(renderer.root, 'Send code').props.disabled).toBe(false);

    await press(button(renderer.root, 'Send code'));

    expect(probes.requestAccountDeletionCode).toHaveBeenCalledTimes(2);
  });

  it('发码失败：留在第一步并给出发送失败文案', async () => {
    probes.requestAccountDeletionCode.mockRejectedValue(
      new ApiError('mail down', 503, 'email_undeliverable'),
    );
    const renderer = render();
    await reachCodeStage(renderer);

    expect(texts(renderer.root)).toContain("We couldn't send the code. Try again later.");
    expect(hasButton(renderer.root, 'Delete permanently')).toBe(false);
  });

  it('重发按服务端给出的冷却倒计时，归零后才可重发', async () => {
    vi.useFakeTimers();
    const renderer = render();
    await reachCodeStage(renderer);

    expect(button(renderer.root, 'Resend in 60s').props.disabled).toBe(true);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    const resend = button(renderer.root, 'Resend');

    expect(resend.props.disabled).toBe(false);

    await press(resend);

    expect(probes.requestAccountDeletionCode).toHaveBeenCalledTimes(2);
  });

  it('取消不发任何请求', async () => {
    const renderer = render();
    await press(button(renderer.root, 'Cancel'));

    expect(probes.onCancel).toHaveBeenCalledTimes(1);
    expect(probes.requestAccountDeletionCode).not.toHaveBeenCalled();
    expect(probes.removeAccount).not.toHaveBeenCalled();
  });
});
