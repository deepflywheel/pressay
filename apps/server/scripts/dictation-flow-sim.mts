import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { DF_DEV_TEST_ACCOUNT_EMAIL, DF_DEV_TEST_ACCOUNT_OTP } from '@deepflywheel/dev-account';
import {
  CREATE_AUTH_SESSION_ENDPOINT,
  CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT,
  CREATE_SPEECH_RUN_ENDPOINT,
  SPEECH_FLOW_START_SCHEMA,
} from '@pressay/contracts';
import WebSocket from 'ws';

import { localDesktopHeaders } from './lib/probe-client.mjs';
import { makeTimeline, type SimFinal } from './dictation-flow-timeline.mjs';

/**
 * Text pipeline playback (without microphone, real ASR, or interface delivery): Fake ASR events directly drive the real server (HTTP login → ticket →
 * /ws/speech/runs/:runId → sent in accordance with the audio timeline → received as draft_snapshot
 * (Refined). Audio never goes through the server, so any script that can connect to the WS can act as ASR.
 *
 * Scenario constructed according to the unified capability model (nine levels) of competitor research; deep corpus coverage
 * probe:dictation-quality, This script verifies segmentation, two-level routing, serial backlog, and
 * Snapshot rhythm, behaviors unique to real pipelines.
 *
 * Usage (server must be running):
 *   node scripts/toolchain/scripts/sops-env.mjs run pressay server dev -- \
 *     pnpm --dir apps/server exec tsx scripts/dictation-flow-sim.mts
 *
 * PACE=1: Send according to the estimated audio timeline (default); can be individually set to 0.75/1/1.5.
 * SIM_CASES refers to the JSON array of scenarios; STOP_HOLD_MS controls how long to hold the stop button after completion; ASR_LAG_MS defaults to 300.
 * Provide a timeline and snapshots for manual evaluation; keyword checks are only for screening purposes and do not indicate semantic compliance.
 */
const clientHeaders = localDesktopHeaders();
const baseUrl = process.env['PROBE_BASE_URL'] ?? 'http://127.0.0.1:10040';
const pace = Number(process.env['PACE'] ?? '1');
const stopHoldMs = Number(process.env['STOP_HOLD_MS'] ?? '0');
const asrLagMs = Number(process.env['ASR_LAG_MS'] ?? '300');
const captureDirectory = fileURLToPath(new URL('../../../artifacts/captures/', import.meta.url));

interface SimScenario {
  readonly name: string;
  readonly layer: string;
  readonly finals: readonly SimFinal[];
  readonly mustContain?: readonly string[];
  readonly mustNotContain?: readonly string[];
  readonly locale?: string;
}

/** Audio timeline arranged in rough order with 4.5 characters per second in Chinese and 2.5 words per second in English; segmentation triggered when pauses exceed 550ms. */
const SCENARIOS: readonly SimScenario[] = [
  {
    name: '机械清理层：口头禅与结巴重复',
    layer: 'L2',
    finals: [
      { text: '嗯这个方案，', startMs: 0, endMs: 1_600 },
      { text: '呃我觉得可以上线。', startMs: 1_700, endMs: 3_600 },
      { text: '然后我们我们下周先先开会对齐。', startMs: 4_400, endMs: 7_400 },
    ],
    mustContain: ['上线', '开会'],
    mustNotContain: ['嗯', '呃', '我们我们', '先先'],
  },
  {
    name: '意图修正层：句内即时改口',
    layer: 'L4',
    finals: [
      { text: '会议定在上午九点，', startMs: 0, endMs: 2_200 },
      { text: '啊不对，九点半。', startMs: 2_300, endMs: 4_200 },
    ],
    mustContain: ['九点半'],
    mustNotContain: ['不对'],
  },
  {
    name: '意图修正层：任意距离回改（升级路径）',
    layer: 'L4',
    finals: [
      { text: '我们计划下周三发布桌面版。', startMs: 0, endMs: 2_800 },
      { text: '移动版下个月开始内测。', startMs: 3_600, endMs: 6_000 },
      { text: '内测先邀请现有用户。', startMs: 6_800, endMs: 9_000 },
      { text: '风险主要是支付链路还没回归。', startMs: 9_800, endMs: 12_600 },
      { text: '对了，前面桌面版的发布时间改成下周四。', startMs: 13_600, endMs: 17_000 },
    ],
    mustContain: ['下周四', '内测', '支付'],
    mustNotContain: ['下周三'],
  },
  {
    name: '结构成稿层：列表与显式标点口令',
    layer: 'L3+L5',
    finals: [
      { text: '有三件事，', startMs: 0, endMs: 1_400 },
      { text: '第一修登录，第二补测试，第三更新文档。', startMs: 1_500, endMs: 6_000 },
    ],
    mustContain: ['登录', '测试', '文档'],
  },
  {
    name: '跨语言层：中英混说保留代码标识符',
    layer: 'L7',
    finals: [
      { text: '这个 API endpoint 明天 deploy，', startMs: 0, endMs: 3_000 },
      { text: '记得先跑一遍回归。', startMs: 3_100, endMs: 5_200 },
    ],
    mustContain: ['API', 'deploy', '回归'],
  },
  {
    name: '意图修正层：写作旁白不入稿',
    layer: 'L4',
    finals: [
      { text: '我们计划下周交付。', startMs: 0, endMs: 2_200 },
      { text: '这里语气委婉一点，但不能再延期，旁白别写进去。', startMs: 3_000, endMs: 7_600 },
    ],
    mustContain: ['交付'],
    mustNotContain: ['旁白', '别写进去'],
  },
];

function log(step: string, detail = ''): void {
  console.log(`▸ ${step}${detail ? `  ${detail}` : ''}`);
}

async function signIn(): Promise<string> {
  const challengeResponse = await fetch(
    `${baseUrl}/api${CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT.path}`,
    {
      method: 'POST',
      headers: { ...clientHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ email: DF_DEV_TEST_ACCOUNT_EMAIL }),
    },
  );
  if (!challengeResponse.ok) {
    throw new Error(`发码失败 ${challengeResponse.status}：${await challengeResponse.text()}`);
  }
  const { challengeToken } = (await challengeResponse.json()) as { challengeToken: string };
  const response = await fetch(`${baseUrl}/api${CREATE_AUTH_SESSION_ENDPOINT.path}`, {
    method: 'POST',
    headers: { ...clientHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({
      grantType: 'email_otp',
      challengeToken,
      emailOtpCode: DF_DEV_TEST_ACCOUNT_OTP,
    }),
  });
  if (!response.ok) {
    throw new Error(`登录失败 ${response.status}：${await response.text()}`);
  }
  const payload = (await response.json()) as { session: { accessToken: string } };
  return payload.session.accessToken;
}

async function fetchTicket(
  token: string,
): Promise<{ runId: string; ticket: string; channelPath: string }> {
  const response = await fetch(`${baseUrl}/api${CREATE_SPEECH_RUN_ENDPOINT.path}`, {
    method: 'POST',
    headers: {
      ...clientHeaders,
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ requestId: `sim-${Date.now().toString(36)}` }),
  });
  if (!response.ok) {
    throw new Error(`创建 run 失败 ${response.status}：${await response.text()}`);
  }
  return (await response.json()) as { runId: string; ticket: string; channelPath: string };
}

interface SnapshotRecord {
  readonly revision: number;
  readonly quality: string;
  readonly formattedText: string;
  readonly atMs: number;
}

async function runScenario(token: string, scenario: SimScenario): Promise<Record<string, unknown>> {
  const ticket = await fetchTicket(token);
  const wsUrl = `${baseUrl.replace('http', 'ws')}${ticket.channelPath}?ticket=${encodeURIComponent(ticket.ticket)}`;
  const socket = new WebSocket(wsUrl, { headers: clientHeaders });
  const snapshots: SnapshotRecord[] = [];
  let readyAt = 0;
  let stoppedAt = 0;
  let wireStoppedAt = 0;
  let terminalAt = 0;
  const sentEvents: Array<Record<string, unknown>> = [];
  const timeline = makeTimeline(scenario.finals, pace, { stopHoldMs, asrLagMs });
  let refined: Record<string, unknown> | null = null;
  let failure: string | undefined;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.terminate();
      reject(new Error('120 秒内未收到终态结果'));
    }, 120_000);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.close();
      if (error) reject(error);
      else resolve();
    };

    socket.on('open', () => {
      socket.send(
        JSON.stringify(
          SPEECH_FLOW_START_SCHEMA.parse({
            type: 'start',
            config: {
              mode: 'dictation',
              outputLanguage: 'auto',
              spokenLanguages: [],
              vocabulary: [],
            },
          }),
        ),
      );
    });

    socket.on('message', (raw) => {
      void (async () => {
        const message = JSON.parse(String(raw)) as Record<string, unknown>;
        if (message['type'] === 'ready') {
          if (readyAt) throw new Error('重复 ready');
          readyAt = performance.now();
          for (const event of timeline) {
            // Using a ready's absolute monotonic clock scheduling, without accumulating sleep drift, and without waiting for model results.
            const wait = readyAt + event.atMs - performance.now();
            if (wait > 0) await new Promise((next) => setTimeout(next, wait));
            if (settled) return;
            const actualMs = performance.now() - readyAt;
            sentEvents.push({ ...event, actualMs, driftMs: actualMs - event.atMs });
            if (event.type === 'user_stop') {
              stoppedAt = performance.now();
            } else if (event.type === 'stop') {
              wireStoppedAt = performance.now();
              socket.send(JSON.stringify({ type: 'stop' }));
            } else if (event.type === 'transcript_final') {
              socket.send(
                JSON.stringify({
                  type: 'transcript_final',
                  text: event.text,
                  startMs: event.startMs,
                  endMs: event.endMs,
                }),
              );
            }
          }
          return;
        }
        if (message['type'] === 'draft_snapshot') {
          snapshots.push({
            revision: Number(message['revision']),
            quality: String(message['quality']),
            formattedText: String(message['formattedText']),
            atMs: performance.now() - readyAt,
          });
          return;
        }
        if (message['type'] === 'refined') {
          terminalAt = performance.now();
          refined = message;
          finish();
          return;
        }
        if (message['type'] === 'error') {
          finish(new Error(`${String(message['reason'])}: ${String(message['message'])}`));
        }
      })().catch((error: unknown) =>
        finish(error instanceof Error ? error : new Error(String(error))),
      );
    });
    socket.on('error', (error) =>
      finish(error instanceof Error ? error : new Error(String(error))),
    );
    socket.on('close', () => finish(refined ? undefined : new Error('终态前连接关闭')));
  }).catch((error: unknown) => {
    terminalAt = performance.now();
    failure = error instanceof Error ? error.message : String(error);
  });

  const finalText = String((refined as Record<string, unknown> | null)?.['refinedText'] ?? '');
  const quality = String((refined as Record<string, unknown> | null)?.['quality'] ?? '');
  const stopToTerminalMs = stoppedAt ? terminalAt - stoppedAt : null;
  const wireStopToTerminalMs = wireStoppedAt ? terminalAt - wireStoppedAt : null;
  const violations: string[] = failure ? [failure] : [];
  for (const required of scenario.mustContain ?? []) {
    if (!finalText.toLowerCase().includes(required.toLowerCase()))
      violations.push(`缺少「${required}」`);
  }
  for (const forbidden of scenario.mustNotContain ?? []) {
    if (finalText.includes(forbidden)) violations.push(`不应包含「${forbidden}」`);
  }
  if (quality !== 'formatted') violations.push(`终态 quality=${quality}`);

  console.log(
    `${violations.length === 0 ? '✓' : '✗'} [${scenario.layer}] ${scenario.name}（仅机械筛查，语义待复核）`,
  );
  console.log(`   revisions=${snapshots.length} stop→refined=${stopToTerminalMs}ms`);
  for (const snapshot of snapshots) {
    console.log(
      `   r${snapshot.revision}@${snapshot.atMs}ms: ${snapshot.formattedText.replaceAll('\n', '⏎ ')}`,
    );
  }
  console.log(`   终稿：${finalText.replaceAll('\n', '⏎ ')}`);
  for (const violation of violations) console.log(`   ⚠ ${violation}`);
  return {
    runId: ticket.runId,
    name: scenario.name,
    locale: scenario.locale,
    input: scenario,
    sentEvents,
    wireStopToTerminalMs,
    intermediateBeforeStop: snapshots.filter((snapshot) => snapshot.atMs < stoppedAt - readyAt),
    layer: scenario.layer,
    screeningPassed: violations.length === 0,
    ...(failure ? { error: failure } : {}),
    violations,
    snapshots,
    finalText,
    quality,
    stopToTerminalMs,
  };
}

async function main(): Promise<void> {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname)) {
    throw new Error('口述模拟仅限本机开发后端');
  }
  const scenarios = process.env['SIM_CASES']
    ? (JSON.parse(readFileSync(process.env['SIM_CASES'], 'utf8')) as SimScenario[])
    : SCENARIOS;
  for (const scenario of scenarios) makeTimeline(scenario.finals, pace, { stopHoldMs, asrLagMs });
  const artifactDirectory = path.join(captureDirectory, 'dictation-flow-sim');
  const outputPath = path.resolve(
    process.env['SIM_OUTPUT'] ?? path.join(artifactDirectory, `${Date.now()}.json`),
  );
  if (!outputPath.startsWith(`${path.resolve(captureDirectory)}${path.sep}`))
    throw new Error('正文报告必须保存在 captures 目录');
  mkdirSync(path.dirname(outputPath), { recursive: true });
  log(`模拟节奏：${pace}x；停止等待 ${stopHoldMs}ms；模拟 ASR 延迟 ${asrLagMs}ms`);
  const token = await signIn();
  log('登录成功');
  const results: Array<Record<string, unknown>> = [];
  for (const scenario of scenarios) {
    try {
      results.push(await runScenario(token, scenario));
    } catch (error) {
      results.push({
        name: scenario.name,
        screeningPassed: false,
        input: scenario,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    writeFileSync(
      outputPath,
      `${JSON.stringify({ generatedAt: new Date().toISOString(), pace, stopHoldMs, asrLagMs, results }, null, 2)}\n`,
    );
  }
  const failed = results.filter((result) => !result['screeningPassed']).length;
  writeFileSync(
    outputPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        pace,
        stopHoldMs,
        asrLagMs,
        scope: '模拟 ASR 时间轴的真实文本服务；人工复核语义，不代表麦克风/ASR/界面 E2E',
        screeningPassed: results.length - failed,
        failed,
        results,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`\n机械筛查：${results.length - failed}/${results.length}；语义仍需复核`);
  console.log(`报告：${outputPath}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error('模拟失败：', error instanceof Error ? error.message : error);
  process.exit(1);
});
