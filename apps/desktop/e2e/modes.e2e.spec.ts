import { createHash, randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  DEFAULT_MY_PREFERENCES,
  findLanguage,
  SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA,
} from '@pressay/contracts';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { advanceDeterministicAudioClock, installDeterministicAudioClock } from './audio-clock.js';
import { observeWebSocketJson } from './websocket-input.js';
import {
  cleanupE2eResources,
  e2eAppEntry,
  e2eEnvironment,
  e2eExecutablePath,
  fakeHelperKeyMonitorReady,
  fakeHelperProcessId,
  helperDeliveries,
  hostGatewayCalls,
  trackServerConnections,
  writeHelperScenario,
  writeSignedInState,
} from './runtime.js';

/** Three entrances share the real main process, audio capture, IPC, and delivery, with only the providers and external targets being replaced. */
test('[pressay-rf-2026-11-03-2] 桌面三个键明确选择模式，无选区创作与选区回复保护原文', async () => {
  test.setTimeout(120_000);
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-three-modes-'));
  const user = {
    id: '6e2e0000-0000-4000-8000-000000000031',
    email: 'dev@df.test',
    createdAt: '2026-01-01T00:00:00Z',
  };
  writeSignedInState(directory, {
    token: 'desktop-modes-token-0123456789abcdef',
    user,
    device: {
      voiceShortcut: ['F19'],
      translationShortcut: ['F18'],
      commandShortcut: ['F17'],
      interactionSounds: false,
    },
  });
  const scenarios = [
    {
      keys: ['F19'],
      selection: '不要误进指令',
      spoken: '明天开会',
      result: '明天开会。',
      mode: 'dictation',
      language: 'auto',
    },
    {
      keys: ['F18'],
      selection: null,
      spoken: '明天晚到十分钟',
      result: 'I will be ten minutes late tomorrow.',
      mode: 'dictation',
      language: 'en-US',
    },
    {
      keys: ['F17'],
      selection: null,
      spoken: '帮我写一条请假消息',
      result: '我明天请假一天。',
      mode: 'command',
      delivery: 'insert',
    },
    {
      keys: ['F17'],
      selection: '请在周五提交报告',
      spoken: '改得更客气',
      result: '请您在周五提交报告，谢谢。',
      mode: 'command',
      delivery: 'replace',
    },
    {
      keys: ['F17'],
      selection: '邀请你周五参加活动',
      spoken: '帮我客气地婉拒',
      result: '感谢邀请，这次无法参加。',
      mode: 'command',
      delivery: 'insert',
      clipboard: true,
    },
    {
      keys: ['F17'],
      selection: '旧应用中的草稿',
      spoken: '把草稿改短',
      result: '缩短后的草稿。',
      mode: 'command',
      delivery: 'replace',
      clipboard: true,
      hostChanged: true,
    },
  ];
  const context = {
    appBundleId: 'test.editor',
    appName: 'Test Editor',
    appPid: 4321,
    focusTargetId: 'test-editor-field',
    editable: true,
    secure: false,
  };
  const transcriptFrames: Record<string, unknown>[] = [];
  const configMessages: Record<string, unknown>[] = [];
  const commands: Record<string, unknown>[] = [];
  type Conversation = { scenario: (typeof scenarios)[number]; started?: boolean };
  type Admission = { conversation?: Conversation };
  const byTicket = new Map<string, Admission>();
  const byPath = new Map<string, Admission>();
  let activeConversation: Conversation | undefined;
  let disconnected = false;
  let resumed = false;
  let preferences = { ...DEFAULT_MY_PREFERENCES, onboardingCompleted: true };
  let app: ElectronApplication | undefined;
  const json = (res: ServerResponse, status: number, body: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length
      ? (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>)
      : {};
    if (req.url === '/api/v1/me/preferences' && req.method === 'PATCH') {
      preferences = { ...preferences, ...body };
      return json(res, 200, preferences);
    }
    if (req.url === '/api/v1/me')
      return json(res, 200, {
        user,
        preferences,
        quota: {
          wordsUsedThisPeriod: 0,
          wordsLimitPerPeriod: 10000,
          periodEndsAt: '2099-01-01T00:00:00Z',
          noticeLevel: 'none',
        },
        stats: { totalRuns: 0, totalWords: 0, secondsSaved: 0, averageWordsPerMinute: 0 },
        entitlement: { source: 'free' },
      });
    if (req.url === '/api/v1/speech/runs') {
      const continuation = body.continuationTicket;
      const admission = typeof continuation === 'string' ? byTicket.get(continuation) : {};
      if (!admission) return json(res, 400, { code: 'invalid_request', message: '未知的接续票据' });
      const runId = randomUUID(),
        ticket = randomUUID(),
        channelPath = `/ws/speech/runs/${runId}`;
      byTicket.set(ticket, admission);
      byPath.set(channelPath, admission);
      return json(res, 200, {
        runId,
        ticket,
        expiresAt: '2099-01-01T00:00:00Z',
        channelPath,
        providerGrant: {
          version: 1,
          provider: 'soniox',
          model: 'test',
          region: 'us',
          credentialSecret: 'three-mode-provider-secret',
          websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
          expiresAt: '2099-01-01T00:00:00Z',
          maxSessionSeconds: 60,
        },
      });
    }
    if (req.url === '/api/v1/commands') {
      commands.push(body);
      const scenario = scenarios.find((item) => item.spoken === body.instruction)!;
      return json(res, 200, {
        requestId: body.requestId,
        text: scenario.result,
        wordCount: 9,
        delivery: scenario.delivery,
      });
    }
    if (req.url === '/api/v1/events') {
      res.writeHead(204).end();
      return;
    }
    return json(res, 503, { code: 'upstream_unavailable', message: 'fixture unavailable' });
  });
  const closeConnections = trackServerConnections(server);
  server.on('upgrade', (req, socket, head) => {
    const admission = byPath.get(new URL(req.url ?? '/', 'http://localhost').pathname);
    // Compatible with issuing reconnection without a continuation ticket, still a test task that is not yet completed.
    const conversation = admission?.conversation ?? activeConversation;
    if (!admission || !conversation) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    admission.conversation = conversation;
    const { scenario } = conversation;
    const accept = createHash('sha1')
      .update(`${String(req.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const send = (message: unknown) => {
      const data = Buffer.from(JSON.stringify(message));
      const header =
        data.length < 126
          ? Buffer.from([0x81, data.length])
          : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]);
      socket.write(Buffer.concat([header, data]));
    };
    observeWebSocketJson(socket, head, (message) => {
      if (message.type === 'start') {
        if (!conversation.started) configMessages.push(message.config as Record<string, unknown>);
        else if (scenario.clipboard && !scenario.hostChanged && disconnected) resumed = true;
        conversation.started = true;
        send({ type: 'ready' });
      }
      if (message.type === 'transcript_partial' || message.type === 'transcript_final')
        transcriptFrames.push(message);
      if (message.type === 'transcript_final')
        send({ type: 'transcript', committedText: scenario.spoken, pendingText: '' });
      if (message.type === 'stop') {
        // After reproduction, the channel disconnects; the continuation should return the same scenario's organized results.
        if (scenario.clipboard && !scenario.hostChanged && !disconnected) {
          disconnected = true;
          socket.destroy();
          return;
        }
        send({
          type: 'refined',
          refinedText: scenario.mode === 'command' ? scenario.spoken : scenario.result,
          wordCount: 9,
          detectedLanguage: 'zh',
          quality: scenario.mode === 'command' ? 'instruction' : 'formatted',
        });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  writeHelperScenario(directory, { accessibility: true, microphone: 'granted', context });
  try {
    app = await electron.launch({
      executablePath: e2eExecutablePath,
      args: [
        e2eAppEntry,
        '--no-sandbox',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--mute-audio',
      ],
      env: e2eEnvironment(directory, {
        PRESSAY_API_BASE_URL: `http://127.0.0.1:${port}`,
        PRESSAY_FAKE_SPEECH_TRANSCRIPTS: JSON.stringify(scenarios.map((item) => item.spoken)),
      }),
    });
    const page = async (fragment: string): Promise<Page> => {
      await expect
        .poll(() => app!.windows().some((item) => item.url().includes(`${fragment}.html`)))
        .toBe(true);
      return app!.windows().find((item) => item.url().includes(`${fragment}.html`))!;
    };
    const hub = await page('hub');

    await expect(hub.getByTestId('home-mode-guide').getByRole('heading', { level: 3 })).toHaveCount(
      3,
    );
    const audio = await page('audio');
    await installDeterministicAudioClock(audio);
    await expect.poll(() => fakeHelperKeyMonitorReady(directory)).toBe(true);
    const pid = fakeHelperProcessId(directory)!;
    const tap = () =>
      app!.evaluate((_electron, helperPid) => {
        process.kill(helperPid, 'SIGUSR1');
      }, pid);
    for (const [i, scenario] of scenarios.entries()) {
      activeConversation = { scenario };
      writeHelperScenario(directory, {
        accessibility: true,
        microphone: 'granted',
        context,
        selectedText: scenario.selection,
        pressedKeys: scenario.keys,
        tapOnPressSignal: true,
      });
      await tap();
      if (i === 1) {
        const picker = await page('translation');
        await expect(picker.getByRole('dialog')).toBeVisible();
        expect(await hub.evaluate(() => window.pressay.voice.getState())).toMatchObject({
          phase: 'idle',
          confirmed: false,
        });
        expect(await picker.locator('.kbd').count()).toBe(0);
        await page('capsule');
        await expect
          .poll(() =>
            app!.evaluate(({ BrowserWindow }) =>
              BrowserWindow.getAllWindows()
                .find((window) => window.webContents.getURL().includes('capsule.html'))
                ?.isVisible(),
            ),
          )
          .toBe(false);
        const fill = await picker.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.background = 'var(--color-float)';
          document.body.append(probe);
          const actual = getComputedStyle(
            document.querySelector('.translation-picker')!,
          ).backgroundColor;
          const expected = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return { actual, expected };
        });
        expect(fill.actual).not.toBe('rgba(0, 0, 0, 0)');
        expect(fill.actual).toBe(fill.expected);
        await picker.screenshot({ path: test.info().outputPath('translation-first-use.png') });
        // If the selection is successful, this temporary window will be destroyed, possibly before Playwright receives the completion response for the click.
        await Promise.all([
          picker.waitForEvent('close'),
          picker
            .getByRole('button', { name: findLanguage('en-US')!.native, exact: true })
            .click()
            .catch((error) => {
              if (!picker.isClosed()) throw error;
            }),
        ]);
        await expect
          .poll(() => app!.windows().some((window) => window.url().includes('translation.html')))
          .toBe(false);
        await expect
          .poll(() => hub.evaluate(() => window.pressay.settings.get()))
          .toMatchObject({ preferences: { translationLanguages: ['en-US'] } });
        // Click to start this translation process; no second shortcut will be sent. The original recording and delivery assertions continue to apply to this run.
      }
      await expect
        .poll(() => hub.evaluate(() => window.pressay.voice.getState()))
        .toMatchObject({ confirmed: true, mode: scenario.mode });
      await expect.poll(() => configMessages.length).toBe(i + 1);
      if (scenario.language)
        expect(configMessages[i]).toMatchObject({ outputLanguage: scenario.language });
      await advanceDeterministicAudioClock(audio);
      if (scenario.hostChanged) {
        writeHelperScenario(directory, {
          accessibility: true,
          microphone: 'granted',
          context: {
            ...context,
            appBundleId: 'test.other-editor',
            appName: 'Other Editor',
            appPid: 4322,
            focusTargetId: 'other-editor-field',
          },
          selectedText: scenario.selection,
          pressedKeys: scenario.keys,
          tapOnPressSignal: true,
        });
      }
      await tap();
      if (scenario.clipboard) {
        await expect
          .poll(() =>
            hostGatewayCalls(directory).some(
              (call) => call.kind === 'clipboard-write' && call.text === scenario.result,
            ),
          )
          .toBe(true);
        expect(
          helperDeliveries(directory).some((delivery) => delivery.text === scenario.result),
        ).toBe(false);
      } else
        await expect
          .poll(() =>
            helperDeliveries(directory).some(
              (delivery) => delivery.inserted && delivery.text === scenario.result,
            ),
          )
          .toBe(true);
      await expect
        .poll(() => hub.evaluate(() => window.pressay.voice.getState()))
        .toMatchObject({ phase: scenario.clipboard ? 'idle' : 'succeeded' });
      if (!scenario.clipboard)
        await expect
          .poll(() => hub.evaluate(() => window.pressay.voice.getState()))
          .toMatchObject({ phase: 'idle' });
    }

    expect(commands).toHaveLength(4);
    expect(commands[0]).toMatchObject({ text: '', semantics: 'writing' });
    expect(commands[2]).toMatchObject({ text: '邀请你周五参加活动', semantics: 'writing' });
    expect(commands[3]).toMatchObject({ text: '旧应用中的草稿', semantics: 'writing' });
    expect(resumed).toBe(true);
    expect(transcriptFrames.some((frame) => frame.type === 'transcript_final')).toBe(true);
    for (const frame of transcriptFrames) SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.parse(frame);
  } finally {
    await cleanupE2eResources({
      app,
      userDataDirectory: directory,
      servers: [server],
      closeServerConnections: [closeConnections],
    });
  }
});
