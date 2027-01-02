import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayLocale } from '@pressay/contracts';

const probes = vi.hoisted(() => ({
  dispatch: vi.fn(),
  consentOwnerIds: [] as string[],
  os: 'ios' as 'ios' | 'android' | 'harmony',
}));

vi.mock('../../../native/platform', () => ({
  get IS_HARMONY() {
    return probes.os === 'harmony';
  },
  get KEYBOARD_PLATFORM() {
    return probes.os === 'ios' ? 'ios' : 'android';
  },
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
vi.mock('heroui-native', () => import('../../../test-support/heroui-native'));
vi.mock('react-native-safe-area-context', () => import('../../../test-support/safe-area-context'));
vi.mock('../../../ui/KeyboardInsetView', () => import('../../../test-support/keyboard-inset'));
vi.mock('../../AppProvider', () => ({
  useApp: () => ({
    state: {
      ownerId: 'u1',
      device: { consentOwnerIds: probes.consentOwnerIds, consentOwnerId: null },
    },
    dispatch: probes.dispatch,
  }),
}));

import { LocaleProvider } from '../../../ui/i18n';
import { Progress } from '../../../ui/primitives';
import { PrivacyConsentScreen } from './PrivacyConsentScreen';

const mounted: ReactTestRenderer[] = [];
beforeEach(() => {
  probes.dispatch.mockClear();
  probes.consentOwnerIds = [];
  probes.os = 'ios';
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

  function openDetails(locale: DisplayLocale): string {
    const { root } = renderConsent(locale);
    const details = root.find(
      (node) => String(node.type) === 'Text' && node.props.accessibilityRole === 'button',
    );
    act(() => details.props.onPress());
    const dialog = root.find((node) => String(node.type) === 'Modal');
    expect(dialog.props.visible).toBe(true);
    return texts(dialog).join(' ');
  }

  it.each([
    [
      'en-US',
      'regular dictation',
      'two text snapshots',
      'entire contents of a short field',
      'first sends AWS',
      'only if AWS returns no valid result',
    ],
    [
      'zh-CN',
      '普通口述成功直接写入',
      '修改前后的两份局部文字快照',
      '短输入框的全部内容',
      '先将写入文字、两份快照和可取得的应用名交给 AWS',
      '只有未得到有效结果时，才可能再交给阿里云百炼',
    ],
    [
      'zh-TW',
      '普通口述成功直接寫入',
      '修改前後的兩份局部文字快照',
      '短輸入框的全部內容',
      '先將寫入文字、兩份快照和可取得的 App 名稱交給 AWS',
      '只有未得到有效結果時，才可能再交給阿里雲百煉',
    ],
  ] as const)(
    '%s 用户同意前打开详情可见普通口述修改、短输入框范围和学词服务商依次处理的条件',
    (locale, direct, snapshots, shortField, first, fallback) => {
      const shown = openDetails(locale);
      for (const fact of [direct, '15', snapshots, shortField, '5,000', first, fallback])
        expect(shown).toContain(fact);
      expect(shown.indexOf(first)).toBeLessThan(shown.indexOf(fallback));
      expect(shown.match(/30 (?:天|days)/gu)).toHaveLength(2);
      expect(shown).toContain(locale === 'en-US' ? 'two years' : '2 年');
      expect(probes.dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'zh-CN',
      '检测到选区',
      '不会为学词读取选中的文字',
      '最后一份有效快照',
      '光标前后各最多 5,000 个 UTF-16 码元',
      '每份快照包含选区',
    ],
    [
      'en-US',
      'detects a selection',
      'does not read selected text for word learning',
      'last valid snapshot',
      '5,000 UTF-16 code units on each side of the cursor',
      'Each covers the selection',
    ],
    [
      'zh-TW',
      '偵測到選取範圍',
      '不會為了學習用詞而讀取選取的文字',
      '最後一份有效快照',
      '游標前後各最多 5,000 個 UTF-16 碼元',
      '每份快照包含選取範圍',
    ],
  ] as const)(
    '%s 鸿蒙检测到选区时结束观察，只有 iOS 和 Android 快照可包含选区',
    (locale, selection, skip, lastValid, limit, includesSelection) => {
      probes.os = 'harmony';
      const harmony = openDetails(locale);
      for (const fact of [selection, skip, lastValid, limit]) expect(harmony).toContain(fact);
      expect(harmony).not.toContain(includesSelection);
      for (const os of ['ios', 'android'] as const) {
        probes.os = os;
        const shown = openDetails(locale);
        expect(shown).toContain(includesSelection);
        expect(shown).not.toContain(skip);
      }
      expect(probes.dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['ios', 'iOS 键盘不会随这些文字发送当前应用的名称或标识'],
    ['android', 'Android 键盘还会把能取得的应用名和标识发给 Pressay。其中只有应用名会交给模型'],
    ['harmony', '鸿蒙键盘还会把能取得的应用标识发给 Pressay。模型不会收到应用标识或名称'],
  ] as const)('%s 用户打开详情时可见该平台学词请求中应用名和标识各自的接收方', (os, disclosure) => {
    probes.os = os;
    const shown = openDetails('zh-CN');
    expect(shown).toContain(disclosure);
    expect(shown.match(/(?:iOS |Android |鸿蒙)键盘/gu)).toHaveLength(1);
  });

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
