/** Common preview addresses, default states, and stubs for desktop UI review scripts. */

import { lookupDevPort } from '@deepflywheel/ports';
import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import { ONBOARDING_FLOW_VERSION } from '../../src/shared/onboarding-flow.ts';
import { DEFAULT_DESKTOP_DEVICE_SETTINGS } from '../../src/shared/device-settings.ts';

// Follow the actual port of the dev server material used in the same session: use the lease port if there is a valid lease, otherwise fall back to the standard port.
const webAssetsPort = lookupDevPort({
  appKey: process.env.PRESSAY_PORT_LEASE_KEY ?? 'pressay',
  service: 'web-assets',
  port: 10047,
});
export const webAssetsOrigin = `http://127.0.0.1:${webAssetsPort}`;
export const previewDefaults = {
  device: {
    ...DEFAULT_DESKTOP_DEVICE_SETTINGS,
    onboardingFlowVersion: ONBOARDING_FLOW_VERSION,
    translationShortcut: ['Fn', 'LeftShift'],
    commandShortcut: ['Fn', 'Space'],
  },
  preferences: DEFAULT_MY_PREFERENCES,
  locale: 'zh-CN',
};

/**
 * Bridge stake.
 *
 * In the browser context, only self-contained string-based functions are allowed.
 * No variables from this module can be referenced. Data should be filled according to the schema of packages/contracts.
 * If the shapes don't match, it will cause a crash at the rendering layer, which is actually a useful validation.
 */
export function installBridge(defaults) {
  const noop = () => {};
  const off = () => noop;

  const HISTORY = [
    {
      id: 'h1',
      status: 'inserted',
      mode: 'dictation',
      text: '咱们晨会改到九点半吧？',
      appName: '飞书',
      detectedLanguage: 'zh',
      durationMs: 8400,
      wordCount: 11,
      createdAt: '2026-09-15T09:12:00.000Z',
    },
    {
      id: 'h2',
      status: 'inserted',
      mode: 'command',
      text: 'Thanks for the draft. I’ll review it this afternoon and send my feedback tomorrow.',
      command: {
        original: '谢谢你发来的初稿。我今天下午会看完，明天给你反馈。',
        instruction: '翻译成英文。',
      },
      appName: 'Gmail',
      detectedLanguage: 'zh',
      durationMs: 6200,
      wordCount: 18,
      createdAt: '2026-09-15T08:40:00.000Z',
    },
    {
      id: 'h3',
      status: 'inserted',
      mode: 'command',
      text: '• 完成官网页面\n• 测试注册流程\n• 发出上线邮件',
      command: {
        original: '完成官网页面，测试注册流程，再发出上线邮件。',
        instruction: '整理成三个要点。',
      },
      appName: '备忘录',
      detectedLanguage: 'zh',
      durationMs: 2100,
      wordCount: 20,
      createdAt: '2026-09-15T08:05:00.000Z',
    },
    {
      id: 'h4',
      status: 'inserted',
      mode: 'dictation',
      text: '明天下午四点在三楼会议室开会。',
      appName: '备忘录',
      detectedLanguage: 'zh',
      durationMs: 11800,
      wordCount: 16,
      createdAt: '2026-09-14T16:30:00.000Z',
    },
  ];

  const DICTIONARY = [
    { id: 'd1', word: 'Pressay', source: 'manual', createdAt: '2026-07-18T10:00:00.000Z' },
    { id: 'd2', word: 'DeepFlywheel', source: 'manual', createdAt: '2026-07-18T10:01:00.000Z' },
    { id: 'd3', word: '飞轮效应', source: 'learned', createdAt: '2026-07-19T14:22:00.000Z' },
    { id: 'd4', word: 'Kubernetes', source: 'manual', createdAt: '2026-07-20T09:15:00.000Z' },
    { id: 'd5', word: '灰度发布', source: 'learned', createdAt: '2026-07-20T11:40:00.000Z' },
  ];

  DICTIONARY.forEach((entry) => {
    entry.heardAs = [];
    entry.pinned = false;
  });

  const SETTINGS = {
    device: {
      ...defaults.device,
      localeOverride: defaults.locale,
      lastSeenProductUpdate: '0.9',
      lastSeenProductUpdateRevision:
        defaults.lastSeenProductUpdateRevision === undefined
          ? 'desktop-three-modes-v1'
          : defaults.lastSeenProductUpdateRevision,
      onboardingStep: defaults.onboardingStep ?? 0,
    },
    preferences: {
      ...defaults.preferences,
      locale: defaults.locale,
      onboardingCompleted: true,
      historyRetention: 'forever',
    },
    locale: defaults.locale,
  };

  const settingsListeners = new Set();
  const resultListeners = new Set();
  const wrongModeListeners = new Set();
  const practiceHintListeners = new Set();
  window.__pressayPreviewHint = () => practiceHintListeners.forEach((listener) => listener());
  let practiceId = null;
  window.__pressayPreviewWrongMode = (mode) =>
    wrongModeListeners.forEach((listener) => listener(practiceId, mode));
  window.__pressayPreviewResult = (result) =>
    resultListeners.forEach((listener) =>
      listener({ practiceId, destination: 'field', ...result }),
    );
  window.pressay = {
    app: {
      getPlatform: () => 'darwin',
      getVersion: () => Promise.resolve('0.9.0'),
      restart: () => Promise.resolve(),
      openExternal: () => Promise.resolve(),
      quit: () => Promise.resolve(),
    },
    admission: { get: () => Promise.resolve(null), onChanged: off },
    auth: {
      getState: () =>
        Promise.resolve({
          signedIn: defaults.signedIn ?? true,
          preferences: SETTINGS.preferences,
          quota: {
            wordsUsedThisPeriod: 3200,
            wordsLimitPerPeriod: 10000,
            periodEndsAt: '2026-09-21T00:00:00.000Z',
            noticeLevel: 'none',
          },
          stats: {
            totalRuns: 180,
            totalWords: 12600,
            secondsSaved: 11200,
            averageWordsPerMinute: 135,
            totalDurationMs: 5_600_000,
          },
          entitlement: { source: 'free' },
          user: {
            id: 'u1',
            email: 'you@example.com',
            displayName: null,
            plan: 'free',
            locale: defaults.locale,
            createdAt: '2026-07-01T00:00:00.000Z',
          },
        }),
      updateSpeechProvider: (speechProvider) => {
        SETTINGS.preferences.speechProvider = speechProvider;
        settingsListeners.forEach((listener) => listener({ ...SETTINGS }));
        return Promise.resolve({ ok: true });
      },
      startBrowserLogin: () => Promise.resolve({ ok: true }),
      cancelLogin: () => Promise.resolve(),
      onBrowserFailed: () => () => {},
      signOut: () => Promise.resolve(),
      onStateChanged: off,
    },
    speech: {
      getProviders: () =>
        Promise.resolve({
          revision: 1,
          providers: [
            {
              id: 'soniox',
              displayName: 'Soniox',
              autoEligible: true,
              privacyPolicyUrl: 'https://soniox.com/policies/privacy-policy',
            },
            {
              id: 'bailian',
              displayName: defaults.locale === 'en-US' ? 'Alibaba Cloud Bailian' : '阿里云百炼',
              autoEligible: true,
              privacyPolicyUrl: 'https://www.alibabacloud.com/help/faq-detail/42425.htm',
            },
          ],
        }),
    },
    settings: {
      get: () => Promise.resolve(SETTINGS),
      update: (patch) => {
        Object.assign(SETTINGS.device, patch.device);
        Object.assign(SETTINGS.preferences, patch.preferences);
        settingsListeners.forEach((listener) => listener(SETTINGS));
        return Promise.resolve(SETTINGS);
      },
      onChanged: (listener) => {
        settingsListeners.add(listener);
        return () => settingsListeners.delete(listener);
      },
    },
    permissions: {
      get: () =>
        Promise.resolve({ accessibility: true, microphone: 'granted', keyMonitorRunning: true }),
      requestAccessibility: () =>
        Promise.resolve({ accessibility: true, microphone: 'granted', keyMonitorRunning: true }),
      requestMicrophone: () =>
        Promise.resolve({ accessibility: true, microphone: 'granted', keyMonitorRunning: true }),
      openSettings: () => Promise.resolve(),
      onChanged: off,
    },
    onboarding: {
      getSurveyEnabled: () => Promise.resolve(defaults.surveyEnabled === true),
      answerSurvey: noop,
      setShortcutDemoActive: noop,
      setPracticeActive: (active, _target, id) => {
        practiceId = active ? id : null;
      },
      reportPracticeSelection: noop,
      reportPracticeDelivered: noop,
      onPracticeWrongMode: (listener) => {
        wrongModeListeners.add(listener);
        return () => wrongModeListeners.delete(listener);
      },
      onPracticeHint: (listener) => {
        practiceHintListeners.add(listener);
        return () => practiceHintListeners.delete(listener);
      },
      onPracticeResult: (listener) => {
        resultListeners.add(listener);
        return () => resultListeners.delete(listener);
      },
    },
    capsule: { onCaptureChanged: off },
    voice: {
      openChannel: () => Promise.resolve(null),
      reportTranscript: noop,
      reportResult: noop,
      reportFailure: noop,
      stop: noop,
      cancel: noop,
      getState: () =>
        Promise.resolve({
          phase: 'idle',
          mode: 'dictation',
          confirmed: false,
          runId: null,
          failureKind: null,
        }),
      onStateChanged: off,
      onStartRequested: off,
      onStopRequested: off,
      onCancelRequested: off,
    },
    recordings: {
      listPlayable: () => Promise.resolve([]),
      list: () => Promise.resolve([]),
      onChanged: off,
      recover: () => Promise.resolve(''),
      remove: () => Promise.resolve(),
    },
    history: {
      list: () => Promise.resolve(HISTORY),
      remove: () => Promise.resolve(),
      copy: () => Promise.resolve(),
      onChanged: off,
    },
    dictionary: {
      list: () => Promise.resolve(DICTIONARY),
      add: () => Promise.resolve(DICTIONARY),
      remove: () => Promise.resolve(DICTIONARY),
      onChanged: off,
    },
    windows: {
      openHub: () => Promise.resolve(),
      closeSelf: () => Promise.resolve(),
      completeOnboarding: () => Promise.resolve(),
      setInteractive: noop,
      onHubRouteRequested: off,
      onEditableFocusProbeRequested: off,
      replyEditableFocusProbe: noop,
    },
    updates: {
      checkSilently: () => Promise.resolve(),
      setDialogOpen: () => Promise.resolve(),
      get: () =>
        Promise.resolve({
          status: 'up-to-date',
          currentVersion: '0.2.0',
          latestVersion: '0.2.0',
          percent: 0,
          message: null,
        }),
      check: () =>
        Promise.resolve({
          status: 'up-to-date',
          currentVersion: '0.2.0',
          latestVersion: '0.2.0',
          percent: 0,
          message: null,
        }),
      install: () => Promise.resolve(),
      onChanged: off,
    },
    alerts: {
      get: () => Promise.resolve(null),
      runAction: () => Promise.resolve(),
      dismiss: () => Promise.resolve(),
      onChanged: off,
    },
    keyboard: {
      onKeysChanged: off,
      startCapture: () => Promise.resolve(),
      validateBinding: () => Promise.resolve({ valid: true }),
      stopCapture: () => Promise.resolve(),
      onCaptured: off,
    },
  };
}
