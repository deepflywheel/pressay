import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayLocale } from '@pressay/contracts';

const probes = vi.hoisted(() => ({
  dispatch: vi.fn(),
  consentOwnerIds: [] as string[],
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
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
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
    Platform: { OS: 'ios' },
    useColorScheme: () => 'light',
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  };
});
vi.mock('heroui-native', () => import('../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../test-support/safe-area-context'));
vi.mock('../../ui/KeyboardInsetView', () => import('../../test-support/keyboard-inset'));
vi.mock('../AppProvider', () => ({
  useApp: () => ({
    state: {
      ownerId: 'u1',
      device: { consentOwnerIds: probes.consentOwnerIds, consentOwnerId: null },
    },
    dispatch: probes.dispatch,
  }),
}));

import { LocaleProvider } from '../../ui/i18n';
import { Progress } from '../../ui/primitives';
import { PrivacyConsentScreen } from './PrivacyConsentScreen';

const mounted: ReactTestRenderer[] = [];
beforeEach(() => {
  probes.dispatch.mockClear();
  probes.consentOwnerIds = [];
});
afterEach(() => {
  act(() => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
});

function texts(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => React.Children.toArray(node.props.children as React.ReactNode))
    .filter((child): child is string => typeof child === 'string');
}

function pressables(root: ReactTestInstance, role: string): ReactTestInstance[] {
  return root.findAll(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityRole === role,
  );
}

describe('数据发送同意页', () => {
  function renderConsent(locale: DisplayLocale = 'en-US'): ReactTestRenderer {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <LocaleProvider locale={locale}>
          <PrivacyConsentScreen />
        </LocaleProvider>,
      );
    });
    mounted.push(renderer);
    return renderer;
  }

  it.each([
    ['en-US', 'See details', 'Agree and continue', 'Close', 'Alibaba Cloud Model Studio'],
    ['zh-CN', '查看处理详情', '同意并继续', '关闭', '阿里云百炼'],
    ['zh-TW', '查看處理詳情', '同意並繼續', '關閉', '阿里雲百煉'],
  ] as const)(
    '%s 授权前可查看不带地区的服务商名称，只有点击同意才记录授权',
    (locale, detailsLabel, agreeLabel, closeLabel, textProvider) => {
      probes.consentOwnerIds = ['earlier'];
      const { root } = renderConsent(locale);
      probes.dispatch.mockClear();

      const dialog = () => root.find((node) => String(node.type) === 'Modal');
      expect(dialog().props.visible).toBe(false);
      expect(root.findAll((node) => node.props.accessibilityRole === 'checkbox')).toHaveLength(0);
      // Agreement page is not part of the onboarding process: no progress bar.
      expect(root.findAll((node) => node.type === Progress)).toHaveLength(0);
      const details = root.find(
        (node) => String(node.type) === 'Text' && node.props.accessibilityRole === 'button',
      );
      expect(details.props.children).toBe(detailsLabel);
      act(() => details.props.onPress());
      expect(dialog().props.visible).toBe(true);
      const shown = texts(dialog()).join(' ');
      for (const provider of ['Soniox', 'ElevenLabs', 'AWS', textProvider])
        expect(shown).toContain(provider);
      expect(shown).not.toMatch(/美国|美國|北京|United States|\bUS\b|Beijing|China/u);
      expect(shown).not.toContain('Amazon Bedrock');
      act(() =>
        pressables(dialog(), 'button')
          .find((node) => node.props.accessibilityLabel === closeLabel)!
          .props.onPress(),
      );
      expect(dialog().props.visible).toBe(false);
      expect(probes.dispatch).not.toHaveBeenCalled();

      const proceed = pressables(root, 'button').find(
        (node) => node.props.accessibilityLabel === agreeLabel,
      )!;
      expect(proceed.props.disabled).toBe(false);
      act(() => proceed.props.onPress());
      // Record only those accounts that have been approved; progress is not updated for these accounts.
      expect(probes.dispatch).toHaveBeenCalledWith({
        type: 'patch-device',
        patch: { consentOwnerIds: ['earlier', 'u1'] },
      });
    },
  );
});
