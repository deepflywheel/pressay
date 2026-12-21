import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_MY_PREFERENCES, type MyPreferences } from '@pressay/contracts';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

import {
  advanceDeterministicAudioClock,
  installDeterministicAudioClock,
  installDeterministicMicrophoneLevel,
} from './audio-clock.js';
import {
  cleanupE2eResources,
  e2eAppEntry,
  e2eEnvironment,
  e2eExecutablePath,
  fakeHelperKeyMonitorReady,
  hostGatewayCalls,
  fakeHelperProcessId,
  helperDeliveries,
  speechStreamCalls,
  trackServerConnections,
  writeDeviceState,
  writeHelperScenario,
  writeSignedInState,
} from './runtime.js';
import { observeWebSocketJson } from './websocket-input.js';
import { enterExtensionTeaching } from './onboarding-footer.js';
import { ONBOARDING_FLOW_VERSION, ONBOARDING_STEP_KEYS } from '../src/shared/onboarding-flow.js';
import { onboardingExamples } from './onboarding-examples.js';

const USER_ID = '6e2e0000-0000-4000-8000-000000000014';
const SERVER_RUN_ID = '6e2e0000-0000-4000-8000-00000000a014';
const ACCESS_TOKEN = 'e2e-auth-token-0123456789abcdef0123456789abcdef';
const user = {
  id: USER_ID,
  email: 'dev@df.test',
  createdAt: '2026-01-01T00:00:00.000Z',
};

interface RequestRecord {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

test('浏览器交接登录完成引导后立即正常输入，后台练习不接管新口述，重启保留完成状态', async () => {
  test.setTimeout(120_000);
  const requests: RequestRecord[] = [];
  let preferences: MyPreferences = { ...DEFAULT_MY_PREFERENCES };
  let server: Server | undefined;
  let closeSpeechSockets: (() => void) | undefined;
  let app: ElectronApplication | undefined;
  let helperPid: number | null = null;
  const speechProtocolMessages: Record<string, unknown>[] = [];
  let discardedPreconnections = 0;
  const userDataDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-auth-onboarding-'));
  writeDeviceState(userDataDirectory, { localeOverride: 'zh-CN' });
  writeHelperScenario(userDataDirectory, { accessibility: true, microphone: 'granted' });

  try {
    server = createServer(async (request, response) => {
      const body = await readJsonBody(request);
      requests.push({ method: request.method ?? '', url: request.url ?? '', body });

      if (request.method === 'POST' && request.url === '/api/v1/auth/sessions') {
        const grant = body as { grantType: string; ticket: string; codeVerifier: string };
        expect(grant.grantType).toBe('handoff_ticket');
        expect(grant.ticket).toBe('t'.repeat(43));
        const opened = hostGatewayCalls(userDataDirectory).find(
          (call) => call['kind'] === 'open-external',
        )!;
        const challenge = new URLSearchParams(new URL(String(opened['url'])).hash.slice(1)).get(
          'challenge',
        );
        expect(createHash('sha256').update(grant.codeVerifier).digest('base64url')).toBe(challenge);
        return json(response, 200, {
          session: {
            accessToken: ACCESS_TOKEN,
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          },
          user,
        });
      }
      if (request.method === 'GET' && request.url === '/api/v1/me') {
        return json(response, 200, meResponse(preferences));
      }
      if (request.method === 'PATCH' && request.url === '/api/v1/me/preferences') {
        preferences = { ...preferences, ...(body as Partial<MyPreferences>) };
        return json(response, 200, preferences);
      }
      if (request.method === 'POST' && request.url === '/api/v1/events') {
        response.writeHead(204).end();
        return;
      }
      if (request.method === 'GET' && request.url === '/api/v1/feature-flags') {
        return json(response, 200, { flags: { desktopOnboardingSurvey: true } });
      }
      if (request.method === 'PATCH' && request.url === '/api/v1/onboarding/survey') {
        response.writeHead(204).end();
        return;
      }
      if (request.method === 'POST' && request.url === '/api/v1/commands') {
        const { requestId, instruction, text } = body as {
          requestId: string;
          instruction: string;
          text: string;
        };
        const example = onboardingExamples.find(
          (entry) =>
            entry.mode === 'command' && entry.spoken === instruction && entry.original === text,
        );
        if (!example)
          return json(response, 400, { code: 'invalid_request', message: 'Unexpected command' });
        return json(response, 200, {
          requestId: typeof requestId === 'string' ? requestId : 'e2e-command',
          text: example.result,
          wordCount: 12,
          delivery: example.id === 'rewrite' ? 'replace' : 'insert',
        });
      }
      if (request.method === 'POST' && request.url === '/api/v1/speech/runs') {
        return json(response, 200, {
          runId: SERVER_RUN_ID,
          ticket: 'e2e-channel-ticket-0123456789',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          channelPath: `/ws/speech/runs/${SERVER_RUN_ID}`,
          providerGrant: {
            version: 1,
            provider: 'soniox',
            model: 'e2e-onboarding-transport',
            region: 'us',
            credentialSecret: 'e2e-provider-secret-0123456789',
            websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            maxSessionSeconds: 60,
          },
        });
      }
      return json(response, 404, { code: 'not_found', message: 'not found' });
    });
    closeSpeechSockets = installSpeechWebSocket(server, speechProtocolMessages);
    const port = await listen(server);
    const environment = e2eEnvironment(userDataDirectory, {
      PRESSAY_API_BASE_URL: `http://127.0.0.1:${String(port)}`,
      PRESSAY_FAKE_SPEECH_TRANSCRIPTS: JSON.stringify([
        // Long-press to cancel, and the pre-connection will still open; the substitute can collect samples by pressing the connection. This operation shall not generate any audio or transcription.
        '作废预连接不得提交的转录',
        ...onboardingExamples.map((example) => example.spoken),
        '引导后正常输入',
      ]),
    });

    app = await launch(environment);
    const login = await windowByUrl(app, 'login');
    await login.getByTestId('sign-in-google').click();
    await expect
      .poll(
        () =>
          hostGatewayCalls(userDataDirectory).filter((call) => call['kind'] === 'open-external')
            .length,
      )
      .toBe(1);
    const opened = hostGatewayCalls(userDataDirectory).find(
      (call) => call['kind'] === 'open-external',
    )!;
    const flow = new URLSearchParams(new URL(String(opened['url'])).hash.slice(1)).get('flow');
    await app.evaluate(
      ({ app: application }, url) => {
        application.emit('open-url', { preventDefault() {} }, url);
      },
      `pressay-e2e://auth/browser#flow=${flow}&ticket=${'t'.repeat(43)}`,
    );

    const onboarding = await windowByUrl(app, 'onboarding');

    await expect(onboarding.locator('[data-onboarding-step="provider"]')).toBeVisible();
    await expect(onboarding.getByTestId('onboarding-back')).toHaveCount(0);
    await onboarding.getByTestId('provider-continue').click();
    await expect(onboarding.getByTestId('permissions-continue')).toBeVisible();
    await onboarding.getByTestId('onboarding-back').click();
    await expect(onboarding.locator('[data-onboarding-step="provider"]')).toBeVisible();
    await onboarding.getByTestId('provider-continue').click();
    await expect(onboarding.getByTestId('permissions-continue')).toBeVisible();
    await expect(
      onboarding.getByTestId('onboarding-stages').locator('[data-stage-key]'),
    ).toHaveCount(3);
    await expect.poll(() => countRequests(requests, 'GET', '/api/v1/me')).toBeGreaterThan(0);
    await installDeterministicMicrophoneLevel(onboarding);
    await onboarding.getByRole('button', { name: '继续', exact: true }).click();

    await expect(onboarding.getByText('已检测到麦克风输入。')).toBeVisible();
    await onboarding.getByRole('button', { name: '是的，继续', exact: true }).click();
    await onboarding.getByRole('button', { name: '确认并继续', exact: true }).click();

    await expect(onboarding.getByTestId('onboarding-dictation-intro')).toBeVisible();
    await onboarding.getByRole('button', { name: '继续', exact: true }).click();

    await expect.poll(() => fakeHelperProcessId(userDataDirectory)).not.toBeNull();
    helperPid = fakeHelperProcessId(userDataDirectory);
    if (!helperPid) throw new Error('fake helper PID 没有进入正式 journal');
    await expect.poll(() => fakeHelperKeyMonitorReady(userDataDirectory)).toBe(true);
    await focusWindow(app, onboarding);
    await signalFakeHelper(app, helperPid, 'SIGUSR1');

    await expect(onboarding.locator('main').getByText('已识别到这个快捷键。')).toBeVisible();

    await signalFakeHelper(app, helperPid, 'SIGUSR2');

    await expect(onboarding.getByRole('button', { name: '是的，继续', exact: true })).toBeVisible();
    await expect
      .poll(() => onboarding.evaluate(() => window.pressay.voice.getState()))
      .toMatchObject({ phase: 'idle', runId: null });
    await onboarding.getByRole('button', { name: '是的，继续', exact: true }).click();
    const audio = await windowByUrl(app, 'audio');
    await installDeterministicAudioClock(audio);
    const practiceField = onboarding.getByTestId('onboarding-practice-field');

    for (const [index, example] of onboardingExamples.entries()) {
      const pressMode = async (mode: 'dictation' | 'translation' | 'command'): Promise<void> => {
        const keys = await onboarding.evaluate(async (mode) => {
          const device = (await window.pressay.settings.get()).device;
          return (
            (mode === 'translation'
              ? device.translationShortcut
              : mode === 'command'
                ? device.commandShortcut
                : device.voiceShortcut) ?? []
          );
        }, mode);
        writeHelperScenario(userDataDirectory, {
          accessibility: true,
          microphone: 'granted',
          pressedKeys: keys,
        });
        await focusWindow(app!, onboarding);
        await signalFakeHelper(app!, helperPid!, 'SIGUSR1');
        await signalFakeHelper(app!, helperPid!, 'SIGUSR2');
      };
      if (example.id === 'translate' || example.id === 'rewrite') {
        await enterExtensionTeaching(
          onboarding,
          example.id === 'translate' ? 'translation' : 'command',
          pressMode,
        );
      }
      await expect(
        onboarding.getByRole('heading', { name: example.title, exact: true }),
      ).toBeVisible();
      await expect(practiceField).toHaveValue(example.original);
      await expect(onboarding.getByRole('button', { name: '继续', exact: true })).toHaveCount(0);
      await expect(onboarding.getByTestId('onboarding-skip-practice')).toBeVisible();
      if (example.mode === 'command' && example.original) {
        // Do not present both steps to the user at the same time before selection; only display the instructions for this example on the left after selection.
        await expect(
          onboarding
            .getByTestId('onboarding-practice-guide')
            .getByText(example.spoken, { exact: true }),
        ).toHaveCount(0);
        await practiceField.selectText();
        await expect(onboarding.getByTestId('practice-selection')).toHaveCount(0);
        expect(
          await practiceField.evaluate((node) => {
            const field = node as HTMLTextAreaElement;
            return field.value.slice(field.selectionStart, field.selectionEnd);
          }),
        ).toBe(example.original);
        await expect(
          onboarding
            .getByTestId('onboarding-practice-guide')
            .getByText(example.spoken, { exact: true }),
        ).toBeVisible();
      }
      const guide = onboarding.getByTestId('onboarding-practice-guide');
      const guideText = await guide.innerText();

      if (index === 0) {
        await focusWindow(app, onboarding);
        await signalFakeHelper(app, helperPid, 'SIGUSR1');
        await expect(onboarding.getByTestId('onboarding-practice-hint')).toHaveText(
          '点按一下即可开始，无需长按。',
        );
        await signalFakeHelper(app, helperPid, 'SIGUSR2');
        await expect
          .poll(() => onboarding.evaluate(() => window.pressay.voice.getState()))
          .toMatchObject({ phase: 'idle', confirmed: false });
        await expect(onboarding.getByRole('button', { name: '继续', exact: true })).toHaveCount(0);
        await expect(onboarding.getByTestId('onboarding-skip-practice')).toBeVisible();
        // First combination pass allows pre-record and ticket application. Do not upload audio or submit transcription before clicking confirm.
        expect(
          speechStreamCalls(userDataDirectory).filter((entry) => entry['kind'] === 'audio'),
        ).toHaveLength(0);
        expect(
          speechProtocolMessages.filter((message) => message['type'] === 'transcript_final'),
        ).toHaveLength(0);
        discardedPreconnections = speechStreamCalls(userDataDirectory).filter(
          (entry) => entry['kind'] === 'open',
        ).length;
        await expect
          .poll(
            () =>
              speechStreamCalls(userDataDirectory).filter((entry) => entry['kind'] === 'end')
                .length,
          )
          .toBe(discardedPreconnections);
        expect(
          speechStreamCalls(userDataDirectory)
            .filter((entry) => entry['kind'] === 'end')
            .every((entry) => entry['audioBytes'] === 0),
        ).toBe(true);
        await onboarding.screenshot({ path: test.info().outputPath('long-press-teaching.png') });
      }

      // The actual press/release of the helper is handled by ShortcutEngine, and the audio and text channels are returned to the formal practice UI.
      await focusWindow(app, onboarding);
      await pressMode(example.mode);
      await expect
        .poll(() => onboarding.evaluate(() => window.pressay.voice.getState()))
        .toMatchObject({
          confirmed: true,
          mode: example.mode === 'translation' ? 'dictation' : example.mode,
        });
      await expect(onboarding.getByTestId('onboarding-practice-hint')).toHaveCount(0);
      await expect
        .poll(
          () =>
            speechStreamCalls(userDataDirectory).filter((entry) => entry['kind'] === 'open').length,
          { timeout: 10_000 },
        )
        .toBe(discardedPreconnections + index + 1);
      await advanceDeterministicAudioClock(audio);
      await expect
        .poll(
          () =>
            speechProtocolMessages.filter((message) => message['type'] === 'transcript_final')
              .length,
        )
        .toBe(index + 1);
      // All modes are uniformly ended with oral binding, and the exercise cannot be completed by relying on repeated start combination keys.
      await pressMode('dictation');
      await expect(practiceField).toHaveValue(
        example.readOnly ? example.original : example.result,
        { timeout: 15_000 },
      );
      if (example.mode === 'command') {
        if (example.readOnly) {
          const notice = await windowByUrl(app, 'alert');
          await expect(notice.getByText(example.result, { exact: true })).toBeVisible();
          await notice.screenshot({
            path: test.info().outputPath(`${example.id}-actual-notice.png`),
          });
        }
        expect(
          requests.filter((record) => record.url === '/api/v1/commands').at(-1)?.body,
        ).toMatchObject({
          semantics: 'writing',
          text: example.original,
          instruction: example.spoken,
        });
      }
      const start = speechProtocolMessages.filter((message) => message['type'] === 'start')[index]!;
      expect(start['config']).toMatchObject({
        mode: example.mode === 'command' ? 'command' : 'dictation',
        outputLanguage: example.mode === 'translation' ? 'en-US' : 'auto',
      });
      await onboarding.screenshot({
        path: test.info().outputPath(`${example.id}-actual-result.png`),
      });
      await expect(onboarding.getByRole('button', { name: '继续', exact: true })).toBeEnabled();
      await expect(onboarding.getByTestId('onboarding-skip-practice')).toHaveCount(0);
      await expect(guide).toHaveText(guideText, { useInnerText: true });
      await onboarding.getByRole('button', { name: '继续', exact: true }).click();
    }

    expect(
      speechStreamCalls(userDataDirectory).filter((entry) => entry['kind'] === 'open'),
    ).toHaveLength(discardedPreconnections + onboardingExamples.length);
    expect(requests.filter((record) => record.url === '/api/v1/commands')).toHaveLength(2);
    const audioEntries = speechStreamCalls(userDataDirectory).filter(
      (entry) => entry['kind'] === 'audio',
    );
    // The network boundary is a continuous Ogg Opus; 20ms real blocks and 200ms protocol silence are checked according to the input timeline.
    expect(audioEntries.filter((entry) => entry['opusHead'])).toHaveLength(
      onboardingExamples.length,
    );
    expect(
      audioEntries.filter((entry) => Number(entry['bytes']) > 0).every((entry) => entry['oggPage']),
    ).toBe(true);
    expect(audioEntries.some((entry) => entry['inputDurationMs'] === 20)).toBe(true);
    expect(
      audioEntries.every((entry) => [0, 20, 200].includes(Number(entry['inputDurationMs']))),
    ).toBe(true);
    const protocolTypes = speechProtocolMessages.map((message) => message['type']);

    expect(protocolTypes.indexOf('start')).toBeLessThan(
      protocolTypes.indexOf('transcript_partial'),
    );
    expect(protocolTypes.indexOf('transcript_partial')).toBeLessThan(
      protocolTypes.indexOf('transcript_final'),
    );
    expect(protocolTypes.indexOf('transcript_final')).toBeLessThan(protocolTypes.indexOf('stop'));
    expect(protocolTypes).not.toContain('transcript_end');
    // After six examples, there are three pages of questionnaires: The actions selected before cannot be selected; each page of actions corresponds to this question.
    // "Other" has been changed to an input box; you need to fill in some text before proceeding. The industry is on the last page, and "Start Talking" completes the guidance process.
    await expect(onboarding.getByTestId('onboarding-survey-source')).toBeVisible();
    await expect(onboarding.getByRole('button', { name: '继续', exact: true })).toBeDisabled();
    await onboarding.locator('[data-survey-choice="other"]').click();
    const otherField = onboarding.getByPlaceholder('请具体说明');

    await expect(otherField).toBeFocused();
    await expect(onboarding.getByRole('button', { name: '继续', exact: true })).toBeDisabled();
    await otherField.fill('即刻');
    await onboarding.getByRole('button', { name: '继续', exact: true }).click();

    await expect(onboarding.getByTestId('onboarding-survey-role')).toBeVisible();
    await onboarding.locator('[data-survey-choice="writer"]').click();
    await onboarding.getByRole('button', { name: '继续', exact: true }).click();

    await expect(onboarding.getByTestId('onboarding-survey-industry')).toBeVisible();
    await expect(onboarding.getByRole('button', { name: '开始说话', exact: true })).toBeDisabled();
    await onboarding.locator('[data-survey-choice="technology"]').click();
    await onboarding.getByRole('button', { name: '开始说话', exact: true }).click();
    await expect
      .poll(() =>
        requests
          .filter((record) => record.url === '/api/v1/onboarding/survey')
          .map((record) => record.body),
      )
      .toEqual([
        {
          question: 'source',
          answer: 'other',
          otherText: '即刻',
          platform: 'macos',
          locale: 'zh-CN',
        },
        { question: 'role', answer: 'writer', platform: 'macos', locale: 'zh-CN' },
        { question: 'industry', answer: 'technology', platform: 'macos', locale: 'zh-CN' },
      ]);

    const hub = await windowByUrl(app, 'hub');

    await expect(hub.getByText('首页', { exact: true })).toBeVisible();
    await expect.poll(() => preferences.onboardingCompleted).toBe(true);
    // All six exercises should not be written into local history, and should be verified by the Hub with access to history.
    expect(await hub.evaluate(() => window.pressay.history.list())).toEqual([]);

    // Completed the user reopening exercise and switched back to the main window. The background exercise must be paused during normal oral communication; the state is not cleared by restarting.
    await hub.evaluate(async (onboardingStep) => {
      await window.pressay.settings.update({ device: { onboardingStep } });
      await window.pressay.windows.openOnboarding();
    }, ONBOARDING_STEP_KEYS.indexOf('practice-fillers'));
    const backgroundPractice = await windowByUrl(app, 'onboarding');

    await expect(backgroundPractice.getByTestId('onboarding-practice-field')).toBeVisible();
    writeHelperScenario(userDataDirectory, {
      accessibility: true,
      microphone: 'granted',
      pressedKeys: (await hub.evaluate(() => window.pressay.settings.get())).device.voiceShortcut,
    });
    await focusWindow(app, hub);
    await signalFakeHelper(app, helperPid, 'SIGUSR1');
    await signalFakeHelper(app, helperPid, 'SIGUSR2');
    await expect
      .poll(
        () =>
          speechStreamCalls(userDataDirectory).filter((entry) => entry['kind'] === 'open').length,
      )
      .toBe(discardedPreconnections + onboardingExamples.length + 1);
    await advanceDeterministicAudioClock(audio);
    await expect
      .poll(
        () =>
          speechProtocolMessages.filter((message) => message['type'] === 'transcript_final').length,
      )
      .toBe(onboardingExamples.length + 1);
    await signalFakeHelper(app, helperPid, 'SIGUSR1');
    await signalFakeHelper(app, helperPid, 'SIGUSR2');
    await expect
      .poll(() => helperDeliveries(userDataDirectory))
      .toEqual([expect.objectContaining({ text: '引导后正常输入。', inserted: true })]);
    await expect
      .poll(() => hub.evaluate(() => window.pressay.history.list()))
      .toEqual([expect.objectContaining({ text: '引导后正常输入。', status: 'inserted' })]);
    const backgroundWindow = await app.browserWindow(backgroundPractice);
    await backgroundWindow.evaluate((window) => window.close());

    expect(existsSync(path.join(userDataDirectory, 'auth.json'))).toBe(true);
    expect(
      existsSync(
        path.join(userDataDirectory, 'accounts', encodeURIComponent(USER_ID), 'account.json'),
      ),
    ).toBe(true);
    const firstPid = await app.evaluate(() => process.pid);
    await app.close();
    app = undefined;

    app = await launch(environment);
    const restartedHub = await windowByUrl(app, 'hub');

    expect(await app.evaluate(() => process.pid)).not.toBe(firstPid);
    await expect(restartedHub.getByText('首页', { exact: true })).toBeVisible();

    const restored = await restartedHub.evaluate(() => window.pressay.auth.getState());

    expect(restored).toMatchObject({
      signedIn: true,
      user: { id: USER_ID, email: user.email },
      preferences: { onboardingCompleted: true },
    });
    // Recognize windows by entry file name: When the checkout path contains terms like "onboarding" and "login", the bare fragment may misrecognize each window.
    expect(app.windows().some((page) => page.url().includes('login.html'))).toBe(false);
    expect(app.windows().some((page) => page.url().includes('onboarding.html'))).toBe(false);
  } finally {
    if (app && helperPid) await signalFakeHelper(app, helperPid, 'SIGUSR2').catch(() => undefined);
    closeSpeechSockets?.();
    await cleanupE2eResources({ app, userDataDirectory, servers: [server] });
  }
});

for (const { id, mode, shortcut } of [
  { id: 'translate', mode: '翻译', shortcut: 'F18' },
  { id: 'rewrite', mode: '指令', shortcut: 'F17' },
] as const) {
  test(`macOS 在${mode}练习选中文字后误按口述键，提示正确快捷键，保留正文和选区且不完成练习`, async () => {
    const userDataDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-practice-wrong-mode-'));
    const example = onboardingExamples.find((entry) => entry.id === id)!;
    const preferences: MyPreferences = {
      ...DEFAULT_MY_PREFERENCES,
      onboardingCompleted: false,
      translationLanguages: ['en-US'],
    };
    const server = createServer((request, response) => {
      if (request.url === '/api/v1/me') return json(response, 200, meResponse(preferences));
      if (request.url === '/api/v1/feature-flags') return json(response, 200, { flags: {} });
      if (request.url === '/api/v1/events') return response.writeHead(204).end();
      return json(response, 404, { code: 'not_found', message: 'not found' });
    });
    const closeConnections = trackServerConnections(server);
    let app: ElectronApplication | undefined;
    try {
      const onboardingStep = ONBOARDING_STEP_KEYS.indexOf(`practice-${id}`);
      writeSignedInState(userDataDirectory, {
        token: ACCESS_TOKEN,
        user,
        preferences,
        device: {
          onboardingOwnerId: USER_ID,
          onboardingFlowVersion: ONBOARDING_FLOW_VERSION,
          onboardingStep,
          voiceShortcut: ['F19'],
          translationShortcut: ['F18'],
          commandShortcut: ['F17'],
        },
      });
      writeHelperScenario(userDataDirectory, {
        accessibility: true,
        microphone: 'granted',
        pressedKeys: ['F19'],
        tapOnPressSignal: true,
      });
      const port = await listen(server);
      app = await launch(
        e2eEnvironment(userDataDirectory, {
          PRESSAY_API_BASE_URL: `http://127.0.0.1:${port}`,
        }),
      );
      const onboarding = await windowByUrl(app, 'onboarding');
      await expect(onboarding.locator(`[data-onboarding-step="practice-${id}"]`)).toBeVisible();
      await expect.poll(() => fakeHelperKeyMonitorReady(userDataDirectory)).toBe(true);
      const helperPid = fakeHelperProcessId(userDataDirectory);
      if (!helperPid) throw new Error('Missing fake helper PID');
      await focusWindow(app, onboarding);
      const field = onboarding.getByTestId('onboarding-practice-field');
      const draft = example.original || '这段草稿需要保留。';
      await expect(field).toHaveValue(example.original);
      if (!example.original) await field.fill(draft);
      await field.selectText();
      await expect(onboarding.getByTestId('onboarding-practice-guide')).toContainText(
        example.spoken,
      );

      await signalFakeHelper(app, helperPid, 'SIGUSR1');
      const hint = onboarding.getByTestId('onboarding-practice-hint');
      await expect(hint).toBeVisible();
      await expect(hint).toContainText('刚才按的是口述键。');
      await expect(hint).toContainText(`练习${mode}。`);
      await expect(hint.getByRole('group', { name: shortcut, exact: true })).toBeVisible();
      await expect(field).toHaveValue(draft);
      expect(
        await field.evaluate((node: HTMLTextAreaElement) => [
          node.selectionStart,
          node.selectionEnd,
        ]),
      ).toEqual([0, draft.length]);
      await expect(onboarding.getByTestId('onboarding-skip-practice')).toBeVisible();
      await expect(onboarding.getByTestId('onboarding-continue-practice')).toHaveCount(0);
      expect(
        await onboarding.evaluate(
          async () => (await window.pressay.settings.get()).device.onboardingStep,
        ),
      ).toBe(onboardingStep);
      expect(await onboarding.evaluate(() => window.pressay.voice.getState())).toMatchObject({
        phase: 'idle',
        confirmed: false,
        runId: null,
      });
      expect(
        speechStreamCalls(userDataDirectory).filter((entry) => entry['kind'] === 'audio'),
      ).toHaveLength(0);
      expect(helperDeliveries(userDataDirectory)).toEqual([]);
    } finally {
      await cleanupE2eResources({
        app,
        userDataDirectory,
        servers: [server],
        closeServerConnections: [closeConnections],
      });
    }
  });
}

async function focusWindow(app: ElectronApplication, page: Page): Promise<void> {
  // E2E shell is a background application; when preparing for real foreground and background attribution, window focus cannot replace application activation.
  if (process.platform === 'darwin') {
    await app.evaluate(({ app: application }) => application.focus({ steal: true }));
    await expect
      .poll(() => app.evaluate(({ app: application }) => application.isActive()))
      .toBe(true);
  }
  const window = await app.browserWindow(page);
  await window.evaluate((target) => target.focus());
  await expect.poll(() => window.evaluate((target) => target.isFocused())).toBe(true);
}

function meResponse(preferences: MyPreferences) {
  return {
    user,
    preferences,
    quota: {
      wordsUsedThisPeriod: 0,
      wordsLimitPerPeriod: 10_000,
      periodEndsAt: '2026-09-01T00:00:00.000Z',
      noticeLevel: 'none',
    },
    stats: { totalRuns: 0, totalWords: 0, secondsSaved: 0, averageWordsPerMinute: 0 },
    entitlement: { source: 'free' },
  };
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (chunks.length === 0) return null;
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function countRequests(records: readonly RequestRecord[], method: string, url: string): number {
  return records.filter((record) => record.method === method && record.url === url).length;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port);
    }),
  );
}

function launch(environment: Record<string, string>): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: e2eExecutablePath,
    args: [
      e2eAppEntry,
      '--no-sandbox',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
    env: environment,
  });
}

async function windowByUrl(app: ElectronApplication, fragment: string): Promise<Page> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const page = app.windows().find((candidate) => candidate.url().includes(`${fragment}.html`));
    if (page) {
      await page.waitForLoadState('domcontentloaded');
      return page;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`窗口没有出现：${fragment}`);
}

function installSpeechWebSocket(
  server: Server,
  protocolMessages: Record<string, unknown>[],
): () => void {
  const sockets = new Set<Duplex>();
  let startedRuns = 0;
  server.on('upgrade', (request, socket, head) => {
    const examples = [
      ...onboardingExamples,
      { mode: 'dictation', spoken: '引导后正常输入', result: '引导后正常输入。' },
    ];
    let script: {
      committedText: string;
      pendingText: string;
      refinedText: string;
      wordCount: number;
    } | null = null;
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    const key = request.headers['sec-websocket-key'] ?? '';
    const accept = createHash('sha1')
      .update(`${String(key)}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.on('error', () => undefined);
    const send = (payload: unknown): void => {
      const data = Buffer.from(JSON.stringify(payload));
      const header =
        data.length < 126
          ? Buffer.from([0x81, data.length])
          : Buffer.from([0x81, 126, data.length >> 8, data.length & 0xff]);
      if (!socket.destroyed) socket.write(Buffer.concat([header, data]));
    };
    let started = false;
    let partialReceived = false;
    let finalReceived = false;
    let refinedSent = false;
    observeWebSocketJson(socket, head, (message) => {
      protocolMessages.push(message);
      if (message['type'] === 'start' && !started) {
        // The handshake may be considered as an invalid pre-connection; only when a formal start message is received can the practice samples be collected.
        const example = examples[startedRuns++];
        if (!example) throw new Error('Unexpected extra practice run');
        script = {
          committedText: example.spoken,
          pendingText: '',
          refinedText: example.mode === 'command' ? example.spoken : example.result,
          wordCount: 18,
        };
        started = true;
        send({ type: 'ready' });
        return;
      }
      if (message['type'] === 'cancel') return;
      if (!script) throw new Error('Speech message arrived before start');
      if (message['type'] === 'transcript_partial') {
        partialReceived = message['text'] === script.committedText;
        return;
      }
      if (message['type'] === 'transcript_final') {
        finalReceived =
          partialReceived &&
          message['text'] === script.committedText &&
          message['language'] === 'zh';
        if (!finalReceived) return;
        send({
          type: 'transcript',
          committedText: script.committedText,
          pendingText: script.pendingText,
        });
        send({
          type: 'draft_snapshot',
          revision: 1,
          formattedText: script.refinedText,
          acceptedRawChars: script.committedText.length + script.pendingText.length,
          quality: 'formatted',
        });
        return;
      }
      if (message['type'] !== 'stop' || refinedSent) return;
      if (!finalReceived) {
        socket.destroy(new Error('stop arrived before provider final'));
        return;
      }
      refinedSent = true;
      send({
        type: 'refined',
        refinedText: script.refinedText,
        detectedLanguage: 'zh',
        wordCount: script.wordCount,
        revision: 2,
        quality: 'formatted',
      });
    });
  });
  // `http.Server.close()` does not own upgraded sockets. Destroy this fixture's connections
  // explicitly so a successful journey cannot hang until the test timeout.
  return () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
  };
}

async function signalFakeHelper(
  app: ElectronApplication,
  pid: number,
  signal: 'SIGUSR1' | 'SIGUSR2',
): Promise<void> {
  await app.evaluate(
    (_electron, request: { pid: number; signal: 'SIGUSR1' | 'SIGUSR2' }) => {
      process.kill(request.pid, request.signal);
    },
    { pid, signal },
  );
}
