// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ProviderStep } from '../../../src/renderer/onboarding/provider-step.js';
import { PrivacySection } from '../../../src/renderer/hub/settings/privacy-section.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';

const soniox = {
  id: 'soniox',
  displayName: 'Soniox',
  processingRegion: '美国',
  autoEligible: true,
  privacyPolicyUrl: 'https://soniox.com/policies/privacy-policy',
};
const bailian = {
  id: 'bailian',
  displayName: '阿里云百炼',
  processingRegion: '中国北京',
  autoEligible: true,
  privacyPolicyUrl: 'https://www.alibabacloud.com/help/faq-detail/42425.htm',
};
const directory = { providers: [soniox, bailian, { ...soniox, id: 'unsupported' }] };
const getProviders = vi.fn(async () => directory);
const updateSpeechProvider = vi.fn<DesktopBridge['auth']['updateSpeechProvider']>();
const openExternal = vi.fn();
const setShortcutDemoActive = vi.fn();
const onNext = vi.fn();
const proceed = () => host.querySelector<HTMLButtonElement>('[data-testid="provider-continue"]')!;
const radios = () => [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  updateSpeechProvider.mockResolvedValue({ ok: true });
  const settings = defaultSettingsView('darwin', 'zh-CN');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: {
      app: { getPlatform: () => 'darwin', openExternal },
      settings: { get: async () => settings, onChanged: () => () => undefined },
      auth: { updateSpeechProvider },
      speech: { getProviders },
      onboarding: { setShortcutDemoActive },
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  __resetDocumentLocalizationForTests();
});

async function render(preferred = 'auto') {
  await act(async () => root.render(createElement(ProviderStep, { preferred, onNext })));
}

it('服务商选择页有焦点时拦截口述快捷键，离开后恢复', async () => {
  await render();
  expect(setShortcutDemoActive).toHaveBeenLastCalledWith(true);
  act(() => root.render(null));
  expect(setShortcutDemoActive).toHaveBeenLastCalledWith(false);
});

it('未设置首选时即使 Soniox 排在第二位也默认选中，直接继续时才保存', async () => {
  getProviders.mockResolvedValueOnce({ providers: [bailian, soniox] });
  await render();
  expect(radios()[1]!.checked).toBe(true);
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe('Soniox');
  expect(proceed().disabled).toBe(false);
  expect(updateSpeechProvider).not.toHaveBeenCalled();
  await act(async () => proceed().click());
  expect(updateSpeechProvider).toHaveBeenCalledExactlyOnceWith('soniox');
  expect(onNext).toHaveBeenCalledOnce();
});

it('Soniox 要求手动选择时不代选，明确选择后可继续', async () => {
  getProviders.mockResolvedValueOnce({ providers: [{ ...soniox, autoEligible: false }, bailian] });
  await render();
  expect(radios().some((input) => input.checked)).toBe(false);
  expect(proceed().disabled).toBe(true);
  await act(async () => radios()[0]!.click());
  expect(proceed().disabled).toBe(false);
});

it('多家可选时首屏强调用户选择和音频直传，查看数据流向后保留选择且不触发保存', async () => {
  await render();
  expect(host.querySelector('h1')?.textContent).toBe('你的声音，比文字更私人。');
  expect(host.textContent).toContain('谁来把你的声音转成文字，由你决定。');
  expect(host.textContent).toContain('口述音频不经过 Pressay 服务器');
  expect(host.textContent).toContain('会尝试另一家');
  expect(host.textContent).not.toMatch(/美国|中国北京|ElevenLabs|必要上下文|主动提交/u);
  expect(
    [...host.querySelectorAll('[role="link"]')].map((link) => link.getAttribute('aria-label')),
  ).toEqual(['Soniox · 隐私政策', '阿里云百炼 · 隐私政策']);
  await act(async () => radios()[1]!.click());
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe('阿里云百炼');
  const more = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  expect(more.textContent).toContain('查看数据流向');
  await act(async () => more.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  for (const phrase of [
    '设备直达语音识别服务商',
    '必要上下文',
    '主动提交',
    '可能自动',
    'ElevenLabs',
    '默认保留',
  ]) {
    expect(dialog.textContent).toContain(phrase);
  }
  await act(async () =>
    dialog.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click(),
  );
  expect(radios()[1]!.checked).toBe(true);
  expect(updateSpeechProvider).not.toHaveBeenCalled();
  expect(onNext).not.toHaveBeenCalled();
});

it.each([
  {
    locale: 'zh-CN',
    fields: [
      '普通口述直接写入',
      '写入的文字',
      '修改前后各一份局部快照',
      '短输入框的全部文字',
      '应用名称和标识符',
    ],
    route: /Amazon Bedrock.*未获得有效结果.*阿里云百炼.*都不会收到本次学词请求中的应用标识符/u,
  },
  {
    locale: 'zh-TW',
    fields: [
      '一般口述直接寫入',
      '寫入的文字',
      '修改前後各一份局部快照',
      '短輸入框的全部文字',
      '應用程式名稱和識別碼',
    ],
    route: /Amazon Bedrock.*未取得有效結果.*阿里雲百煉.*都不會收到這次學詞請求中的應用程式識別碼/u,
  },
  {
    locale: 'en-US',
    fields: [
      'regular dictation directly',
      'inserted text',
      'two snapshots taken before and after',
      'all the text in a short field',
      'app name and identifier',
    ],
    route:
      /Amazon Bedrock.*no valid result.*Alibaba Cloud Model Studio.*Neither provider receives the app identifier/u,
  },
] as const)(
  '$locale 引导详情和设置披露写后学词的两份快照、应用信息和服务商顺序，不触发保存',
  async ({ locale, fields, route }) => {
    vi.spyOn(window.pressay.settings, 'get').mockResolvedValue(
      defaultSettingsView('darwin', locale),
    );
    await render();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
    );
    const disclosure = document.querySelector('[role="dialog"]')?.textContent;
    await act(async () =>
      root.render(createElement(PrivacySection, { preferred: 'soniox', onOpenHistory: vi.fn() })),
    );
    const settings = host.querySelector('section[aria-labelledby="privacy-learning"]')?.textContent;
    for (const copy of [disclosure, settings]) {
      for (const field of fields) expect(copy).toContain(field);
      expect(copy).toMatch(route);
    }
    expect(updateSpeechProvider).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();
  },
);

it('选择首选服务商后等待保存成功才继续，查看隐私政策不会改变选择', async () => {
  let complete!: () => void;
  updateSpeechProvider.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = () => resolve({ ok: true });
    }),
  );
  await render();
  expect(radios().map((input) => input.value)).toEqual(['soniox', 'bailian']);
  expect(radios()[0]!.checked).toBe(true);
  await act(async () => host.querySelectorAll<HTMLElement>('[role="link"]')[1]!.click());
  expect(openExternal).toHaveBeenCalledWith(bailian.privacyPolicyUrl);
  expect(radios()[0]!.checked).toBe(true);
  expect(proceed().disabled).toBe(false);
  await act(async () => radios()[1]!.click());
  expect(radios()[1]!.checked).toBe(true);
  expect(proceed().disabled).toBe(false);
  expect(updateSpeechProvider).not.toHaveBeenCalled();
  await act(async () => {
    proceed().click();
    proceed().click();
  });
  expect(updateSpeechProvider).toHaveBeenCalledExactlyOnceWith('bailian');
  expect(proceed().disabled).toBe(true);
  expect(onNext).not.toHaveBeenCalled();
  await act(async () => complete());
  expect(onNext).toHaveBeenCalledOnce();
});

it('仅一家可用时说明去向，保留原来的首选项', async () => {
  getProviders.mockResolvedValueOnce({ providers: [soniox] });
  await render('bailian');
  expect(radios()).toHaveLength(0);
  expect(host.textContent).toContain('你的口述将由这家服务商转成文字。');
  expect(host.textContent).toContain('Soniox');
  expect(host.textContent).not.toMatch(/美国|中国北京|由你决定/u);
  expect(host.textContent).not.toContain('尝试另一家');
  await act(async () => proceed().click());
  expect(updateSpeechProvider).not.toHaveBeenCalled();
  expect(onNext).toHaveBeenCalledOnce();
});

it('目录加载失败可重试，无可用服务时不会自动越过确认', async () => {
  getProviders.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ providers: [] });
  await render('bailian');
  for (let retry = 0; retry < 2; retry++) {
    expect(proceed().disabled).toBe(true);
    await act(async () =>
      [...host.querySelectorAll('button')].find((button) => button.textContent === '重试')!.click(),
    );
  }
  expect(radios()[1]!.checked).toBe(true);
  expect(onNext).not.toHaveBeenCalled();
});

it('首选保存失败时保留选择，重试成功后继续', async () => {
  updateSpeechProvider.mockRejectedValueOnce(new Error('offline'));
  await render('soniox');
  await act(async () => proceed().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('未能保存');
  expect(onNext).not.toHaveBeenCalled();
  await act(async () => proceed().click());
  expect(updateSpeechProvider).toHaveBeenCalledTimes(2);
  expect(onNext).toHaveBeenCalledOnce();
});

it('服务端拒绝过期选择时重读目录，不会自动提交替代服务', async () => {
  updateSpeechProvider.mockResolvedValueOnce({
    ok: false,
    action: 'reauth',
    message: { key: 'error.unauthorized' },
  });
  getProviders.mockResolvedValueOnce(directory).mockResolvedValueOnce({ providers: [soniox] });
  await render('bailian');
  await act(async () => proceed().click());
  expect(getProviders).toHaveBeenCalledTimes(2);
  expect(radios()).toHaveLength(0);
  expect(onNext).not.toHaveBeenCalled();
  expect(updateSpeechProvider).toHaveBeenCalledExactlyOnceWith('bailian');
});

it.each([
  ['zh-CN', '阿里云百炼', '隐私政策'],
  ['zh-TW', '阿里雲百煉', '隱私政策'],
  ['en-US', 'Alibaba Cloud Bailian', 'Privacy Policy'],
] as const)(
  '%s 设置收到处理地域时，选项和隐私链接只标注服务商名称',
  async (locale, name, policy) => {
    vi.spyOn(window.pressay.settings, 'get').mockResolvedValue(
      defaultSettingsView('darwin', locale),
    );
    await act(async () =>
      root.render(createElement(PrivacySection, { preferred: 'soniox', onOpenHistory: vi.fn() })),
    );
    const live = host.querySelector('section[aria-labelledby="privacy-live"]')!;
    expect(radios().map((radio) => radio.closest('label')?.textContent)).toEqual(['Soniox', name]);
    expect(
      [...live.querySelectorAll('[role="link"]')].map((link) => link.getAttribute('aria-label')),
    ).toEqual([`Soniox · ${policy}`, `${name} · ${policy}`]);
    expect(live.textContent).not.toMatch(/美国|美國|北京|Beijing|United States|\bUS\b/u);
  },
);

it('设置复用同一份目录，切换后立即保存，失败可重试', async () => {
  updateSpeechProvider.mockRejectedValueOnce(new Error('offline'));
  await act(async () =>
    root.render(createElement(PrivacySection, { preferred: 'soniox', onOpenHistory: vi.fn() })),
  );
  expect(radios()[0]!.checked).toBe(true);
  await act(async () => radios()[1]!.click());
  expect(updateSpeechProvider).toHaveBeenCalledExactlyOnceWith('bailian');
  await act(async () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === '重试')!.click(),
  );
  expect(updateSpeechProvider).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
