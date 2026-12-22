#!/usr/bin/env node
import { desktopArtifacts } from '../desktop-artifacts.mjs';
import { assertPressayDesktopExecution } from '../../../../scripts/verification/e2e/desktop-execution.mjs';
assertPressayDesktopExecution(
  'df-macos-host',
  fileURLToPath(new URL('../../../../', import.meta.url)),
);
/**
 * Straight-written real host probe (Electron target successfully injected).
 *
 * Run the entire real link in the isolated host (the same client as `pnpm run verify --gate macos-host`):
 * Launch a bare Electron window as the injection target – similar to Codex/Claude:
 *    Chromium input field that does not expose focus details to AX;
 * 2. Pressay: Real helper for starting the e2e shell with `PRESSAY_HOST_EXCLUSIVE=1`: Key monitoring
 *    Focus context, injection, and clipboard restoration), API and voice channel using native fixtures;
 * 3. Use the system event to truly press the voice shortcut key once (`T_press` freezes in the target), play the deterministic audio, and press it again to end.
 *    The fixture is delivered with a marked final version after `stop`;
 * 4. Reading the textarea value back from the DOM of the target window: The word is only considered complete when it actually lands in the textarea.
 * 5. Make the main thread of the target page wait periodically for another round of oral narration:⌘V must still write the text for this round when the restoration window is delayed in the queue.
 * 6. When the target arrives via ⌘V, shift the focus and then give another oral instruction: The target should take away the text without being slowed down by the focus query of the helper.
 *
 * The host-neutral substitute helper cannot express 'to whom the synthesized key is delivered', so this link can only be verified here.
 * The probe delivers events from the HID entry point, consistent with the real helper's listening layer; if it fails to send out, it will result in a visible failure.
 */
import { createHash, randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { _electron as electron } from '@playwright/test';
import { launchInjectionTarget } from './host-probe-target.mjs';
import { cleanupE2eResources, trackServerConnections } from '../../e2e/resource-cleanup.ts';
import { publicKey, readContext } from '../../tests/support/context-keys.ts';

const execFileAsync = promisify(execFile);
const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const repoRoot = path.resolve(desktopRoot, '../..');
const shellExecutable = path.join(
  repoRoot,
  'artifacts/desktop/runtime-shells/e2e/Pressay E2E.app/Contents/MacOS/Pressay E2E',
);
const e2eAppEntry = path.join(desktopArtifacts, 'dist-e2e/main/index.js');

const MARKER = `Pressay 真实注入验证 ${String(Date.now())}`;
const CLIPBOARD_MARKER = `Pressay 剪贴板恢复验证 ${String(Date.now())}`;

const PROBE_USER_ID = '6e2e0000-0000-4000-8000-00000000aa01';
/** Voice shortcut keys for probes: F19 (macOS key code 80), does not conflict with common system shortcut keys. */
const PROBE_VOICE_KEY_CODE = 80;
const PROBE_VOICE_SHORTCUT = ['F19'];

let targetApplication = null;
let pressayApplication = null;
let apiServer = null;
let closeApiConnections;
const temporaryDirectories = [];

async function cleanup() {
  await cleanupE2eResources({
    apps: [pressayApplication ?? undefined, targetApplication ?? undefined],
    servers: [apiServer ?? undefined],
    closeServerConnections: [closeApiConnections],
    userDataDirectories: temporaryDirectories,
  });
}

/** New Local Storage Layout: auth.json contains only the session and userId, with identities and preferences in the account directory. */
function writeSignedInState(userDataDir) {
  const token = 'host-probe-token-0123456789abcdef0123456789abcdef';
  writeFileSync(
    path.join(userDataDir, 'auth.json'),
    JSON.stringify({
      session: { accessToken: token, expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
      userId: PROBE_USER_ID,
    }),
    { mode: 0o600 },
  );
  const accountDir = path.join(userDataDir, 'accounts', encodeURIComponent(PROBE_USER_ID));
  mkdirSync(accountDir, { recursive: true });
  writeFileSync(
    path.join(accountDir, 'account.json'),
    JSON.stringify({
      encryptionPublicKey: publicKey,
      user: {
        id: PROBE_USER_ID,
        email: 'host-probe@pressay.test',
        createdAt: new Date('2026-01-01T00:00:00Z').toISOString(),
      },
      preferences: {
        displayName: '真实注入探针',
        locale: 'zh-CN',
        speechProvider: 'auto',
        spokenLanguages: ['zh', 'en'],
        outputLanguage: 'auto',
        historyRetention: '30d',
        onboardingCompleted: true,
      },
      pendingPatch: {},
    }),
  );
  writeFileSync(
    path.join(userDataDir, 'device.json'),
    JSON.stringify({
      localeOverride: 'zh-CN',
      showInDock: false,
      voiceShortcut: PROBE_VOICE_SHORTCUT,
    }),
  );
  return token;
}

async function waitFor(predicate, { timeoutMs = 15_000, intervalMs = 200, label = '条件' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`等待超时：${label}`);
}

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (chunks.length === 0) return null;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Parsing the RFC 6455 masked text frame sent by the browser (same implementation as e2e/websocket-input.ts).
 * The final draft is only delivered after the actual `stop` frame arrives, and the client's stop time is not guessed according to the schedule.
 */
function observeWebSocketJson(socket, initialData, onMessage) {
  let pending = initialData;
  const consume = (chunk) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const first = pending[0];
      const second = pending[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLength = second & 0x7f;
      let offset = 2;
      if (payloadLength === 126) {
        if (pending.length < offset + 2) return;
        payloadLength = pending.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLength === 127) {
        if (pending.length < offset + 8) return;
        payloadLength = Number(pending.readBigUInt64BE(offset));
        offset += 8;
      }
      const maskBytes = masked ? 4 : 0;
      if (pending.length < offset + maskBytes + payloadLength) return;
      const mask = masked ? pending.subarray(offset, offset + 4) : null;
      offset += maskBytes;
      const payload = Buffer.from(pending.subarray(offset, offset + payloadLength));
      pending = pending.subarray(offset + payloadLength);
      if (mask) {
        for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
      }
      if (opcode !== 0x1) continue;
      try {
        const parsed = JSON.parse(payload.toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) onMessage(parsed);
      } catch {
        // Invalid input should not cause the fixture process to crash; the product side will still fail with a timeout according to the protocol.
      }
    }
  };
  if (initialData.length > 0) consume(Buffer.alloc(0));
  socket.on('data', consume);
}

/** Pressay Server Clamp: Ticket Interface + Voice Channel; Final version with this round mark, for comparison with the target DOM. */
function startApiFixture() {
  const protocolMessages = [];
  const server = createServer(async (request, response) => {
    const body = await readJsonBody(request).catch(() => null);
    if (request.method === 'GET' && request.url === '/api/v1/me') {
      return json(response, 200, {
        encryptionPublicKey: publicKey,
        user: {
          id: PROBE_USER_ID,
          email: 'host-probe@pressay.test',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        preferences: {
          displayName: '真实注入探针',
          locale: 'zh-CN',
          speechProvider: 'auto',
          spokenLanguages: ['zh', 'en'],
          outputLanguage: 'auto',
          historyRetention: '30d',
          onboardingCompleted: true,
        },
        quota: {
          wordsUsedThisPeriod: 0,
          wordsLimitPerPeriod: 10_000,
          periodEndsAt: '2099-01-01T00:00:00.000Z',
          noticeLevel: 'none',
        },
        stats: { totalRuns: 0, totalWords: 0, secondsSaved: 0, averageWordsPerMinute: 0 },
        entitlement: { source: 'free' },
      });
    }
    if (request.method === 'PATCH' && request.url === '/api/v1/me/preferences')
      return json(response, 200, body ?? {});
    if (request.method === 'POST' && request.url === '/api/v1/events') {
      response.writeHead(204).end();
      return;
    }
    if (request.method === 'POST' && request.url === '/api/v1/speech/runs') {
      const serverRunId = randomUUID();
      return json(response, 200, {
        runId: serverRunId,
        ticket: 'host-probe-channel-ticket-0123456789',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        channelPath: `/ws/speech/runs/${serverRunId}`,
        providerGrant: {
          version: 1,
          provider: 'soniox',
          model: 'host-probe-transport',
          region: 'us',
          credentialSecret: 'host-probe-provider-secret-0123456789',
          websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          maxSessionSeconds: 60,
        },
      });
    }
    return json(response, 404, { code: 'not_found', message: 'not found' });
  });
  closeApiConnections = trackServerConnections(server);
  server.on('upgrade', (request, socket, head) => {
    const key = request.headers['sec-websocket-key'] ?? '';
    const accept = createHash('sha1')
      .update(`${String(key)}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.on('error', () => undefined);
    const send = (payload) => {
      const data = Buffer.from(JSON.stringify(payload));
      const header =
        data.length < 126
          ? Buffer.from([0x81, data.length])
          : Buffer.from([0x81, 126, data.length >> 8, data.length & 0xff]);
      if (!socket.destroyed) socket.write(Buffer.concat([header, data]));
    };
    let started = false;
    let finalReceived = false;
    let refinedSent = false;
    observeWebSocketJson(socket, head, (message) => {
      protocolMessages.push(message);
      if (message.type === 'start' && !started) {
        started = true;
        send({ type: 'ready' });
        return;
      }
      if (message.type === 'transcript_final') {
        finalReceived = true;
        send({ type: 'transcript', committedText: MARKER, pendingText: '' });
        send({
          type: 'draft_snapshot',
          revision: 1,
          formattedText: MARKER,
          acceptedRawChars: MARKER.length,
          quality: 'formatted',
        });
        return;
      }
      if (message.type !== 'stop' || refinedSent || !finalReceived) return;
      refinedSent = true;
      send({
        type: 'refined',
        refinedText: MARKER,
        detectedLanguage: 'zh',
        wordCount: 8,
        revision: 2,
        quality: 'formatted',
      });
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      apiServer = server;
      resolve({ port: server.address().port, protocolMessages });
    }),
  );
}

/** The HID listener cannot detect System Events key presses that are delivered to a higher level; paired events are delivered at the same HID entry. */
function tapDictateKey() {
  try {
    execFileSync(
      'osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        `
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
const down = $.CGEventCreateKeyboardEvent(null, ${String(PROBE_VOICE_KEY_CODE)}, true);
const up = $.CGEventCreateKeyboardEvent(null, ${String(PROBE_VOICE_KEY_CODE)}, false);
if (!down || !up) throw new Error('无法建立测试按键');
$.CGEventPost($.kCGHIDEventTap, down);
// Keep a window for pressing a single real tap; continuous posting may not be able to cross the event tap when the host is under high load.
$.NSThread.sleepForTimeInterval(0.05);
$.CGEventPost($.kCGHIDEventTap, up);
`,
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 10_000,
      },
    );
  } catch (error) {
    throw new Error(
      `探针无法向系统发送语音快捷键（需要给运行探针的进程授予辅助功能/自动化权限）：${String(error.stderr ?? error.message)}`,
    );
  }
}

/** The passenger plane does not have an audio clock: A real AudioWorkletNode is held, and deterministic sampling and packet acknowledgment are added to the message port. */
async function installDeterministicAudioClock(page) {
  await page.evaluate(() => {
    const state = window;
    if (state.__pressayE2eAudioClockInstalled) return;
    state.__pressayE2eAudioClockInstalled = true;
    const Original = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Original {
      constructor(context, name, options) {
        super(context, name, options);
        if (name !== 'pressay-capture') return;
        state.__pressayE2eProcessor = this;
        const close = this.port.close.bind(this.port);
        this.port.close = () => {
          if (state.__pressayE2eProcessor === this) delete state.__pressayE2eProcessor;
          close();
        };
        const postMessage = this.port.postMessage.bind(this.port);
        this.port.postMessage = (data) => {
          postMessage(data);
          if (data.type === 'seal')
            queueMicrotask(() =>
              this.port.dispatchEvent(new MessageEvent('message', { data: { type: 'sealed' } })),
            );
        };
      }
    };
  });
}

async function advanceDeterministicAudioClock(page) {
  await page.waitForFunction(() => Boolean(window.__pressayE2eProcessor));
  return page.evaluate(() => {
    const processor = window.__pressayE2eProcessor;
    const samples = new Float32Array(128).fill(0.125);
    const sampleRate = processor.context.sampleRate;
    const tickCount = Math.ceil(((sampleRate / 16_000) * 640) / samples.length) + 1;
    for (let index = 0; index < tickCount; index += 1) {
      processor.port.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'samples',
            samples,
            startFrame: Math.floor(processor.context.currentTime * sampleRate),
          },
        }),
      );
    }
    return { sampleRate, tickCount };
  });
}

async function main() {
  /* ---------- 1. Inject target: Bare Electron window (Same as Codex/Claude) ---------- */
  const targetDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-probe-target-'));
  temporaryDirectories.push(targetDirectory);
  const target = await launchInjectionTarget(targetDirectory);
  targetApplication = target;
  const initialTargetState = await target.windowState();
  if (initialTargetState.inspectorActive || initialTargetState.debuggingActive)
    throw new Error('输入目标不得启动调试服务');
  if (initialTargetState.spellcheckEnabled) throw new Error('输入目标不得依赖系统拼写检查服务');
  if (!initialTargetState.suspensionBlocked) throw new Error('输入目标未阻止验证期间挂起');
  const targetPreparedInBackground = !initialTargetState.visible && !initialTargetState.focused;
  if (!targetPreparedInBackground)
    throw new Error('输入目标在 Helper 就绪前不应显示或取得窗口焦点');

  /* --------------------- 2. Real Host Mode Startup Pressay --------------------- */
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-host-probe-'));
  temporaryDirectories.push(userDataDir);
  writeSignedInState(userDataDir);
  const { port, protocolMessages } = await startApiFixture();
  const speechJournalPath = path.join(userDataDir, 'speech-journal.ndjson');
  // The provider boundary will append the first record when it is open; an empty stream is created first, and reading during the waiting period will not compete with the first addition.
  writeFileSync(speechJournalPath, '');

  const app = await electron.launch({
    executablePath: shellExecutable,
    // Do not let the package root be resolved by Electron for the production main of package.json.
    // The current candidate explicitly built and verified by the host runner is dist-e2e.
    args: [
      e2eAppEntry,
      '--no-sandbox',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
    env: {
      ...process.env,
      PRESSAY_E2E: '1',
      PRESSAY_E2E_USER_DATA_DIR: userDataDir,
      PRESSAY_HOST_EXCLUSIVE: '1',
      PRESSAY_API_BASE_URL: `http://127.0.0.1:${String(port)}`,
      PRESSAY_FAKE_SPEECH_JOURNAL: speechJournalPath,
    },
  });
  pressayApplication = app;
  await app.evaluate(({ ipcMain }) => {
    globalThis.__pressayProbeAudioFailures = [];
    ipcMain.on('voice:report-failure', (_event, runId, diagnostic, _retryable, kind) => {
      globalThis.__pressayProbeAudioFailures.push({ runId, diagnostic, kind });
    });
  });

  const audioPage = await waitFor(
    () => app.windows().find((candidate) => candidate.url().includes('audio.html')) ?? null,
    { label: '采音 renderer 出现' },
  );
  await audioPage.waitForLoadState('domcontentloaded');
  await installDeterministicAudioClock(audioPage);
  // The real helper must first complete the handshake before it can see the subsequent system buttons.
  await waitFor(
    () =>
      audioPage.evaluate(() =>
        window.pressay.permissions
          .get()
          .then((state) => state.accessibility && state.keyMonitorRunning),
      ),
    { timeoutMs: 20_000, label: '真实 helper 已授权且按键监听已运行' },
  );

  // Activated only once when entering real input validation; polling only for observation, without repeatedly reclaiming the focus that the user has switched away from.
  await target.showInactive();
  // AppKit activation is an asynchronous request; the system first confirms the target PID before making the window a keyboard receiver.
  // Do not continuously show/focus within the same loop of the event loop, nor re-activate the application during polling.
  const targetPid = target.process().pid;
  await execFileAsync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      `
ObjC.import('AppKit');
ObjC.import('Foundation');
const targetPid = ${String(targetPid)};
const application = $.NSRunningApplication.runningApplicationWithProcessIdentifier(targetPid);
if (!application || !application.activateWithOptions($.NSApplicationActivateAllWindows)) {
  throw new Error('系统拒绝激活注入目标，目标 PID=' + targetPid);
}
const deadline = Date.now() + 10000;
let foregroundPid = -1;
while (Date.now() < deadline) {
  foregroundPid = $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  if (foregroundPid === targetPid) break;
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
}
if (foregroundPid !== targetPid) {
  throw new Error('等待系统前台超时，目标 PID=' + targetPid + '，前台 PID=' + foregroundPid);
}
`,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], timeout: 15_000 },
  );
  await target.focus();
  await waitFor(async () => (await target.windowState()).focused, {
    timeoutMs: 10_000,
    intervalMs: 100,
    label: '注入目标成为前台窗口',
  }).catch(async (error) => {
    throw new Error(
      `${error.message}；目标窗口状态：${JSON.stringify(await target.windowState())}`,
      { cause: error },
    );
  });
  if (!(await target.focusEditor())) throw new Error('目标 textarea 未取得焦点');
  await new Promise((resolve) => setTimeout(resolve, 800));

  // The helper delivery will temporarily occupy the system clipboard; write recognizable values first, and then wait for the delay to resume.
  await target.writeClipboard(CLIPBOARD_MARKER);
  const clipboardBeforeInjection = await target.readClipboard();
  if (clipboardBeforeInjection !== CLIPBOARD_MARKER) {
    throw new Error('真实注入前无法建立剪贴板恢复基线');
  }

  /* 3. Click the voice shortcut key → Audio Voice → Click End again ------------------ */
  const runState = () => audioPage.evaluate(() => window.pressay.voice.getState());
  tapDictateKey();
  try {
    await waitFor(async () => (await runState()).confirmed === true, {
      timeoutMs: 10_000,
      label: 'T_confirm：真实按键被 helper 看见并确认为 run',
    });
  } catch (error) {
    console.log(
      JSON.stringify({
        stage: 'dictate-key',
        state: await runState(),
        permissions: await audioPage.evaluate(() => window.pressay.permissions.get()),
      }),
    );
    throw error;
  }
  await waitFor(
    () =>
      readFileSync(speechJournalPath, 'utf8')
        .split('\n')
        .some((line) => line.includes('"kind":"open"')),
    { timeoutMs: 10_000, label: '供应商通道建立' },
  );
  await waitFor(() => protocolMessages.some((message) => message.type === 'context_update'), {
    timeoutMs: 5_000,
    label: '真实上下文补充抵达文本通道',
  });
  const initialEnvelope = protocolMessages.find((message) => message.type === 'start')?.config
    ?.context;
  const updatedEnvelope = protocolMessages.find(
    (message) => message.type === 'context_update',
  )?.context;
  // Messages only carry envelopes; continue verifying the authenticity of AX collection after decrypting with the clamp private key, without using ciphertext to replace content assertion.
  const initialContext = readContext(initialEnvelope);
  const updatedContext = readContext(updatedEnvelope);
  const transmittedContexts = JSON.stringify([initialEnvelope, updatedEnvelope]);
  for (const plain of [
    'Pressay input context fixture',
    'Pressay visible context fixture',
    'PRESSAY_PASSWORD_EXCLUDED',
  ]) {
    if (transmittedContexts.includes(plain)) throw new Error('上下文消息含未加密的采集内容');
  }
  // Parallel verification and delivery: The first package is ready to be carried out, otherwise, it will be delivered once only as a supplement.
  const inputContext = initialContext?.input ? initialContext : updatedContext;
  const contextEvidence = {
    encryptedTransport:
      updatedEnvelope?._encrypted === true &&
      (!initialEnvelope || initialEnvelope._encrypted === true),
    inputMatched: inputContext?.input?.before === 'Pressay input context fixture',
    inputSource: initialContext?.input ? 'start' : 'context_update',
    initialInputMatched: initialContext?.input?.before === 'Pressay input context fixture',
    visibleTextMatched:
      updatedContext?.visibleText?.includes('Pressay visible context fixture') === true,
    secureFieldExcluded: !JSON.stringify([initialContext, updatedContext]).includes(
      'PRESSAY_PASSWORD_EXCLUDED',
    ),
    initialInputUtf16Length: initialContext?.input?.before?.length ?? 0,
    visibleTextUtf16Length: updatedContext?.visibleText?.length ?? 0,
  };
  if (protocolMessages.filter((message) => message.type === 'context_update').length !== 1) {
    throw new Error('真实上下文必须只有一次补充');
  }
  if (inputContext?.input?.before !== 'Pressay input context fixture')
    throw new Error(
      `真实输入框旁证未进入当前会话：${JSON.stringify({
        ...contextEvidence,
        contextPresent: Boolean(initialContext),
        selectedLength: initialContext?.input?.selected?.length ?? null,
        afterLength: initialContext?.input?.after?.length ?? null,
        updatedBeforeLength: updatedContext?.input?.before?.length ?? null,
      })}`,
    );
  if (
    initialContext?.input &&
    JSON.stringify(updatedContext?.input) !== JSON.stringify(initialContext.input)
  ) {
    throw new Error('上下文补充覆盖了首包的初始输入状态');
  }
  if (!updatedContext?.visibleText?.includes('Pressay visible context fixture'))
    throw new Error('真实窗口旁证未进入补充消息');
  const leakedFields = [initialContext, updatedContext].flatMap((context) =>
    Object.entries(context ?? {})
      .filter(([, value]) => JSON.stringify(value).includes('PRESSAY_PASSWORD_EXCLUDED'))
      .map(([name]) => name),
  );
  if (leakedFields.length > 0) throw new Error(`密码字段进入旁证，来源：${leakedFields.join(',')}`);
  await advanceDeterministicAudioClock(audioPage);
  await waitFor(
    () =>
      readFileSync(speechJournalPath, 'utf8')
        .split('\n')
        .some((line) => line.includes('"kind":"audio"')),
    { timeoutMs: 10_000, label: 'PCM 帧抵达供应商通道' },
  );
  await waitFor(() => protocolMessages.some((message) => message.type === 'transcript_final'), {
    timeoutMs: 10_000,
    label: '转录终句抵达语音通道',
  });
  tapDictateKey();

  /* 4. Reading the Injection Results Back from the Target DOM */
  let delivered = '';
  try {
    delivered = await waitFor(
      async () => {
        const value = await target.readInput();
        return value.includes(MARKER) ? value : null;
      },
      { timeoutMs: 15_000, label: '目标 textarea 收到注入文本' },
    );
  } catch {
    delivered = await target.readInput();
  }

  let clipboardAfterDelivery = await target.readClipboard();
  let clipboardRestored = false;
  try {
    clipboardAfterDelivery = await waitFor(
      async () => {
        const value = await target.readClipboard();
        return value === CLIPBOARD_MARKER ? value : null;
      },
      { timeoutMs: 5_000, intervalMs: 50, label: 'helper 恢复原剪贴板' },
    );
    clipboardRestored = true;
  } catch {
    clipboardAfterDelivery = await target.readClipboard();
  }

  // Delivery Diagnosis: Pre-check observations and final outcome, taking the events in the current round's voice.delivery.*.
  let deliveryLog = [];
  try {
    const devlogPath = path.join(repoRoot, 'artifacts/devlogs/desktop.ndjson');
    deliveryLog = readFileSync(devlogPath, 'utf8')
      .split('\n')
      .filter((line) => line.includes('voice.delivery'))
      .slice(-8);
  } catch {
    deliveryLog = ['<读不到 devlog：artifacts/devlogs/desktop.ndjson>'];
  }
  if (deliveryLog.length === 0) deliveryLog = ['<devlog 内无 voice.delivery 事件>'];

  // Capsule exit after final state: Upon successful performance, no Pressay surface shall remain on the screen.
  const capsuleHiddenAfterDelivery = await waitFor(
    () =>
      app.evaluate(({ BrowserWindow }) => {
        const capsule = BrowserWindow.getAllWindows().find((candidate) =>
          candidate.webContents.getURL().includes('capsule.html'),
        );
        return capsule ? !capsule.isVisible() : true;
      }),
    { timeoutMs: 5_000, intervalMs: 100, label: '交付后胶囊退场' },
  ).catch(() => false);

  /* ---- 5. Target page is busy:⌘V queuing after restoration also needs to be written in the text ---- */
  // Wait for the page's main thread to be busy for 2 seconds before stopping. The ⌘V command will only be processed after the busy wait period. The implementation of the fixed delay is described here.
  // The original clipboard will be copied and reported as successful; the restoration will only occur when the target actually reads the text. This round will be marked accordingly.
  // The waiting time must be shorter than the reading timeout of the helper (TextInjector.readTimeout is 3 seconds); otherwise, the test will be downgraded due to timeout.
  await waitFor(async () => ['idle', 'succeeded'].includes((await runState()).phase), {
    timeoutMs: 10_000,
    label: '首轮交付收尾',
  });
  const firstRunId = (await runState()).runId;
  if (!(await target.resetInput(false))) throw new Error('忙目标输入框未就绪');
  await target.writeClipboard(CLIPBOARD_MARKER);
  await audioPage.evaluate(() => {
    window.__pressayE2eProcessor = null;
  });
  const finalsBeforeBusyRound = protocolMessages.filter(
    (message) => message.type === 'transcript_final',
  ).length;
  tapDictateKey();
  await waitFor(
    async () => {
      const state = await runState();
      return state.confirmed === true && state.runId !== firstRunId;
    },
    { timeoutMs: 10_000, label: '忙碌目标：T_confirm' },
  );
  await advanceDeterministicAudioClock(audioPage);
  await waitFor(
    () =>
      protocolMessages.filter((message) => message.type === 'transcript_final').length >
      finalsBeforeBusyRound,
    { timeoutMs: 10_000, label: '忙碌目标：转录终句' },
  );
  const busyAcknowledgement = await target.beginBusy();
  if (
    !busyAcknowledgement.entered ||
    !busyAcknowledgement.focused ||
    Date.now() - busyAcknowledgement.enteredAt >= 1000
  )
    throw new Error('忙目标未及时确认进入阻塞');
  tapDictateKey();
  const busyTargetValue = await waitFor(
    async () => {
      const value = await target.readInput();
      return value.includes(MARKER) || value.includes(CLIPBOARD_MARKER) ? value : null;
    },
    { timeoutMs: 15_000, label: '忙碌目标收到粘贴' },
  ).catch(() => target.readInput());
  const busyTargetDelivered =
    busyTargetValue.includes(MARKER) && !busyTargetValue.includes(CLIPBOARD_MARKER);
  const busyClipboardRestored = await waitFor(
    async () => (await target.readClipboard()) === CLIPBOARD_MARKER,
    { timeoutMs: 5_000, intervalMs: 50, label: '忙碌目标交付后恢复原剪贴板' },
  ).then(
    () => true,
    () => false,
  );

  /* ---- 6. Send focus notifications before pasting: Do not delay removing the text ---- */
  // Claude Desktop sends a focus notification when ⌘V is reached. The target is currently stuck trying to request the intermediary to transfer the text. If the intermediary's main thread...
  // At this point, check the focus of the target. Each query fills the AX timeout (0.25 seconds) before handing over the text. Let the page be reached by ⌘V here.
  // Shift the focus and read back the waiting time for this round of voice.delivery.injection.
  await waitFor(async () => ['idle', 'succeeded'].includes((await runState()).phase), {
    timeoutMs: 10_000,
    label: '忙碌目标轮收尾',
  });
  const busyRunId = (await runState()).runId;
  if (!(await target.resetInput(true))) throw new Error('焦点通知输入框未就绪');
  await target.writeClipboard(CLIPBOARD_MARKER);
  await audioPage.evaluate(() => {
    window.__pressayE2eProcessor = null;
  });
  const finalsBeforeFocusRound = protocolMessages.filter(
    (message) => message.type === 'transcript_final',
  ).length;
  tapDictateKey();
  await waitFor(
    async () => {
      const state = await runState();
      return state.confirmed === true && state.runId !== busyRunId && state.runId !== firstRunId;
    },
    { timeoutMs: 10_000, label: '焦点通知轮：T_confirm' },
  );
  const focusRunId = (await runState()).runId;
  await advanceDeterministicAudioClock(audioPage);
  await waitFor(
    () =>
      protocolMessages.filter((message) => message.type === 'transcript_final').length >
      finalsBeforeFocusRound,
    { timeoutMs: 10_000, label: '焦点通知轮：转录终句' },
  );
  tapDictateKey();
  const focusRoundValue = await waitFor(
    async () => {
      const value = await target.readInput();
      return value.includes(MARKER) || value.includes(CLIPBOARD_MARKER) ? value : null;
    },
    { timeoutMs: 15_000, label: '焦点通知轮收到粘贴' },
  ).catch(() => target.readInput());
  await target.setFocusFlip(false);
  const focusClipboardRestored = await waitFor(
    async () => (await target.readClipboard()) === CLIPBOARD_MARKER,
    { timeoutMs: 5_000, intervalMs: 50, label: '焦点通知轮交付后恢复原剪贴板' },
  ).then(
    () => true,
    () => false,
  );
  const focusRoundReadWaitMs = await waitFor(
    () => {
      try {
        const injection = readFileSync(
          path.join(repoRoot, 'artifacts/devlogs/desktop.ndjson'),
          'utf8',
        )
          .split('\n')
          .filter(
            (line) => line.includes('"voice.delivery.injection"') && line.includes(focusRunId),
          )
          .map((line) => JSON.parse(line))
          .at(-1);
        const readWait = injection?.attributes?.['voice.injection_read_wait_ms'];
        // Layer object: 0ms is also a valid reading and should not be considered as "not read yet".
        return typeof readWait === 'number' ? { readWait } : null;
      } catch {
        return null;
      }
    },
    { timeoutMs: 5_000, intervalMs: 100, label: '焦点通知轮读取等待' },
  ).then(
    ({ readWait }) => readWait,
    () => null,
  );
  // Wait for at least one full AX timeout (250ms) during mutual waiting; normal retrieval takes only a few milliseconds.
  const focusRoundFast =
    focusRoundValue.includes(MARKER) &&
    typeof focusRoundReadWaitMs === 'number' &&
    focusRoundReadWaitMs < 200;

  const deliverySucceeded = delivered.includes(MARKER);
  const ok =
    deliverySucceeded &&
    clipboardRestored &&
    busyClipboardRestored &&
    focusClipboardRestored &&
    capsuleHiddenAfterDelivery &&
    busyTargetDelivered &&
    focusRoundFast;
  if (!ok) {
    const evidence = path.join(
      repoRoot,
      'artifacts/commands/verify/recording-failures',
      `${process.pid}-${Date.now()}`,
    );
    for (const file of readdirSync(userDataDir, { recursive: true }).filter((file) =>
      String(file).endsWith('audio.ogg'),
    )) {
      const destination = path.join(evidence, String(file));
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(path.join(userDataDir, String(file)), destination);
      console.log(`RECORDING_EVIDENCE ${destination}`);
    }
  }
  console.log(
    JSON.stringify(
      {
        ok,
        targetPreparedInBackground,
        deliveredValue: delivered,
        clipboardBeforeInjection,
        clipboardAfterDelivery,
        clipboardRestored,
        busyClipboardRestored,
        focusClipboardRestored,
        capsuleHiddenAfterDelivery,
        busyTargetValue,
        busyTargetDelivered,
        focusRoundReadWaitMs,
        focusRoundFast,
        audioFailures: await app.evaluate(() => globalThis.__pressayProbeAudioFailures),
        speechProtocol: protocolMessages.map((message) => message.type),
        contextEvidence,
        deliveryLog,
      },
      null,
      2,
    ),
  );

  if (!deliverySucceeded) throw new Error('真实 helper 没有把标记文本写入目标 textarea');
  if (!clipboardRestored) throw new Error('真实 helper 交付后没有恢复原剪贴板');
  if (!busyClipboardRestored) throw new Error('忙碌目标交付后没有恢复原剪贴板');
  if (!focusClipboardRestored) throw new Error('焦点通知轮交付后没有恢复原剪贴板');
  if (!capsuleHiddenAfterDelivery) throw new Error('交付后胶囊仍然可见');
  if (!busyTargetDelivered)
    throw new Error('目标页面正忙时没有写入本轮正文（粘出原剪贴板或未写入）');
  if (!focusRoundFast)
    throw new Error(
      `目标发出焦点通知时取走正文被拖慢：读取等待 ${String(focusRoundReadWaitMs)}ms（应小于 200ms）`,
    );
}

main()
  .then(async () => cleanup())
  .catch(async (error) => {
    console.error('[host-probe] 失败：', error);
    if (targetApplication?.diagnostics)
      console.error('[host-probe] 输入目标旁证：', JSON.stringify(targetApplication.diagnostics()));
    await cleanup();
    process.exitCode = 1;
  });
