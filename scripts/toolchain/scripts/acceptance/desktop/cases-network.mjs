/**
 * Desktop acceptance cases that take away or degrade Pressay's path to the backend: R11, R13, R16,
 * R20 (interruptions and recovery) and D17 (backup recognition notice).
 *
 * What the fault proxy does and does not cover (read from the desktop source, not measured):
 *
 *   Through the backend, so `t.network` controls it:
 *     - the speech run ticket request (`POST` speech runs; hedged, 10 s per attempt)
 *     - the text channel WebSocket of a run (`renderer/audio/audio-channel.ts`): transcript relay,
 *       draft snapshots, the refined result
 *     - the file-recognition grant and completion calls, and every other API request (`/v1/me`,
 *       sign-in, dictionary sync, commands, product events)
 *
 *   NOT through the backend, so the proxy cannot touch it:
 *     - the realtime audio stream: Electron main connects straight to the recognition vendor with
 *       the grant the ticket carries (`main/voice/speech-stream-host.ts`); audio never passes
 *       through Pressay's backend
 *     - the audio upload of file recognition (direct to the vendor as well)
 *     - the operating system's own online state: `net.isOnline()` and the renderer's
 *       `offline` / `online` events stay "online" while the proxy refuses
 *
 * Consequences for the criteria, by source:
 *     - With only the backend cut, the text channel drops (`voice.runtime.channel_lost`) and resumes
 *       with a new ticket (`channel_reconnected`); the vendor stream keeps running, so
 *       `speech_stream_lost` / `speech_stream_reconnected` are not expected.
 *     - Every visible network hint of the desktop is tied to what the proxy cannot produce: "这次口述没有
 *       开始 / 当前无法联网" needs the system to report offline, "正在重新连接" needs the vendor stream to
 *       stay lost for 5 s or the system to go offline mid-run, "语音连接已恢复" needs a vendor stream
 *       reconnect. A text-only resume is silent by design. Criteria about those hints are judged
 *       when the hint is observed and reported as not judged otherwise; they are never passed
 *       on the strength of log events alone.
 *     - Each case therefore carries one explicit "not judged" line for the leg the proxy leaves
 *       untouched. Real network loss (Wi-Fi off, packet filter) is still needed for that leg.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brief } from '../report.mjs';
import { probeFileAsr } from './dev-api.mjs';
import { sleep } from './host-shared.mjs';

// --- timings and limits; every number a criterion depends on has a name -------------------------

/** R11: how long the backend stays unreachable before the first attempt. */
const OFFLINE_BEFORE_START_MS = 15_000;
/** R11: "ends within about 1 s", measured from the start key to the terminal event. */
const OFFLINE_START_END_LIMIT_MS = 1_500;
/** R11: how long the script waits for the task to end by itself before it gives up on it. */
const OFFLINE_START_SETTLE_SECONDS = 6;
/** R11: pause between restoring the backend and the retry. */
const RETRY_AFTER_RESTORE_MS = 3_000;

/** R13: speech before the cut, the cut itself, and speech after the restore. */
const LONG_OUTAGE_LEAD_MS = 6_000;
const LONG_OUTAGE_MS = 60_000;
const LONG_OUTAGE_RECOVER_MS = 12_000;
/** R13 second criterion: speech after the cut before stopping while still offline. */
const STOP_OFFLINE_AFTER_CUT_MS = 10_000;

/** R16: five outages of 3 s in one recording; one of them leaves the connections open. */
const RECONNECT_CYCLES = ['refuse', 'refuse', 'stall', 'refuse', 'refuse'];
const SHORT_OUTAGE_MS = 3_000;
const RECONNECT_LEAD_MS = 5_000;
/** R16: longest wait for the text channel to resume after one outage, then a pause before the next. */
const RECONNECT_WAIT_MS = 15_000;
const RECONNECT_SETTLE_MS = 3_000;

/**
 * R20: a weak but workable backend link. The proxy sends `bytesPerSecond / 10` bytes, then waits
 * `latencyMs + 100` ms, so these values give about 2.6 kB/s in each direction with roughly 0.4 s
 * added to every round trip: a poor mobile link, enough for the ticket and the text channel.
 */
const WEAK_BYTES_PER_SECOND = 8_000;
const WEAK_LATENCY_MS = 200;
/** R20: the refined result must be delivered within this long after the stop key. */
const WEAK_DELIVERY_LIMIT_MS = 20_000;

/** D17: longest wait for the notice after starting with the ticket path cut. */
const FALLBACK_NOTICE_WAIT_MS = 25_000;

const TERMINAL_EVENTS = new Set([
  'voice.delivery.completed',
  'voice.delivery.aborted',
  'voice.run.failed',
  'voice.run.cancelled',
  'voice.run.empty',
  'voice.run.discarded',
  'voice.run.aborted',
]);

/** Notification identifiers from `apps/desktop/src/shared/alerts.ts`. */
export const ALERT = {
  offline: 'network.offline',
  signedOut: 'auth.signed-out',
  quotaLow: 'quota.low',
  quotaExhausted: 'quota.exhausted',
  failed: 'run.failed',
  truncated: 'run.truncated',
  rawDelivered: 'run.raw-delivered',
  speechResumed: 'run.speech-resumed',
  speechReconnecting: 'run.speech-reconnecting',
  speechFallback: 'run.speech-fallback',
};
const NETWORK_HINTS = [ALERT.offline, ALERT.speechReconnecting, ALERT.speechResumed];

/**
 * A window every signed-in state keeps open; it carries the full desktop bridge.
 * UNVERIFIED: that the capsule window is always present. `host.bridge` falls back to the first
 * open page when it is not, and the calls made here are not restricted to one window.
 */
const SURFACE = 'capsule.html';

const VENDOR_LEG_REASON =
  '故障代理只在 Pressay 后端通路上；识别音频由主进程直连供应商、不经后端，系统联网状态也不受代理影响，这一段需真实断网或整形（关 Wi-Fi、pfctl）才能判定';

// --- corpus --------------------------------------------------------------------------------------

const JIA = '今天下午三点在二号会议室开项目周会';
const YI = '请大家提前准备好本周的进度和风险';
const BING = '会后把纪要发到项目群里';
const LONG =
  '这周的产品评审安排在周四上午十点。第一项是新版引导流程，请设计同学带上最新的原型。第二项是口述接续的测试结果，重点看断网五秒以内的表现。第三项是下个月的发布计划，市场部需要确认宣传时间。最后请每个人在周三晚上之前把问题清单发到群里，会上逐条过一遍。';

/**
 * Sentences of the long recording. Each has keywords no other sentence uses, so a delivered text
 * can be checked sentence by sentence for loss and for duplication without judging wording.
 */
const LONG_SENTENCES = [
  ['行政部下周一开始更换办公楼的门禁卡。', ['门禁', '行政部']],
  ['财务部提醒大家在月底之前提交差旅报销单。', ['报销', '财务部']],
  ['新来的实习生周三上午到岗，请导师提前准备电脑。', ['实习生', '导师']],
  ['食堂从下个月起增加素食窗口和晚餐供应。', ['食堂', '素食']],
  ['研发团队计划在周五下午演示搜索功能的改进。', ['搜索', '研发']],
  ['市场部正在筹备秋季的客户答谢活动。', ['答谢', '秋季']],
  ['仓库盘点安排在本周六，需要六位同事协助。', ['盘点', '仓库']],
  ['法务同事已经审完供应商合同的第二版。', ['合同', '法务']],
  ['客服中心上周的满意度达到了百分之九十二。', ['满意度', '客服']],
  ['设计组把新版图标发到了共享文件夹里。', ['图标', '文件夹']],
  ['机房空调周日凌晨停机检修两个小时。', ['空调', '机房']],
  ['培训课程改到下周二下午两点在三楼教室进行。', ['培训', '教室']],
  ['销售团队本季度已经签下十七家新客户。', ['销售', '季度']],
  ['请各位把年假计划在周四之前填进表格。', ['年假', '表格']],
  ['班车路线从下周起新增地铁站这一站。', ['班车', '地铁']],
  ['安全演练定在月底，届时会拉响警报。', ['演练', '警报']],
  ['图书角新到了一批管理和编程方面的书。', ['图书', '编程']],
  ['打印机墨盒已经更换，可以正常使用了。', ['打印机', '墨盒']],
  ['下个月的团建地点暂定在郊外的茶园。', ['团建', '茶园']],
  ['最后，会议记录今天晚上会发到每个人的邮箱。', ['邮箱', '会议记录']],
].map(([text, keywords]) => ({ text, keywords }));

/** Reads the format and samples of an uncompressed PCM WAV file, walking its chunks. */
function readPcmWav(file) {
  const bytes = readFileSync(file);
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error(`${file} is not a RIFF WAVE file`);
  }
  let format = null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') format = bytes.subarray(body, body + 16);
    if (id === 'data') {
      if (!format || format.readUInt16LE(0) !== 1) {
        throw new Error(`${file} is not uncompressed PCM`);
      }
      // Streaming writers may leave a placeholder size; never read past the file.
      return { format, data: bytes.subarray(body, Math.min(body + size, bytes.length)) };
    }
    offset = body + size + (size % 2);
  }
  throw new Error(`${file} has no data chunk`);
}

/**
 * Renders each sentence with the host voice and joins the PCM into one microphone file. Returns
 * the file, its length, and where each sentence starts and ends, in seconds.
 */
export function buildSpeechFile(host, sentences, { name, gapSeconds = 0.35 }) {
  const parts = sentences.map((sentence) => ({
    ...sentence,
    ...readPcmWav(host.speech.render(sentence.text).file),
  }));
  const format = parts[0].format;
  if (parts.some((part) => !part.format.equals(format))) {
    throw new Error('rendered sentences differ in sample format');
  }
  const byteRate = format.readUInt32LE(8);
  const blockAlign = format.readUInt16LE(12);
  const gap = Buffer.alloc(Math.round((gapSeconds * byteRate) / blockAlign) * blockAlign);
  const chunks = [];
  const marks = [];
  let position = 0;
  for (const part of parts) {
    marks.push({
      text: part.text,
      keywords: part.keywords ?? [],
      start: position / byteRate,
      end: (position + part.data.length) / byteRate,
    });
    chunks.push(part.data, gap);
    position += part.data.length + gap.length;
  }
  const data = Buffer.concat(chunks);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  format.copy(header, 20);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  const directory = path.join(host.options.workDir, 'corpus');
  mkdirSync(directory, { recursive: true });
  const digest = createHash('sha256')
    .update(sentences.map((sentence) => sentence.text).join('\n'))
    .update(String(host.options.voice))
    .digest('hex')
    .slice(0, 12);
  const file = path.join(directory, `${name}-${digest}.wav`);
  writeFileSync(file, Buffer.concat([header, data]));
  return { file, seconds: data.length / byteRate, marks };
}

const occurrences = (text, part) => (part ? text.split(part).length - 1 : 0);

/**
 * Compares a delivered text with the sentences that were spoken in full before `spokenSeconds`.
 * A sentence is present when any of its keywords is; it is repeated when a keyword occurs twice.
 */
function sentenceCoverage(text, marks, spokenSeconds) {
  const spoken = marks.filter((mark) => mark.end <= spokenSeconds - 1);
  const missing = spoken.filter((mark) => !mark.keywords.some((word) => text.includes(word)));
  const repeated = marks.filter((mark) =>
    mark.keywords.some((word) => occurrences(text, word) > 1),
  );
  return {
    spoken: spoken.length,
    missing: missing.map((mark) => mark.keywords[0]),
    repeated: repeated.map((mark) => mark.keywords[0]),
  };
}

// --- observation helpers -------------------------------------------------------------------------

/**
 * Samples the notification the candidate currently shows. One entry per notification instance,
 * with the text of the notification window when it first appeared.
 */
export function watchAlerts(host, intervalMs = 350) {
  const seen = [];
  let running = true;
  const sample = async () => {
    const alert = await host.bridge('window.pressay.alerts.get()', SURFACE);
    if (!alert) return;
    const now = Date.now();
    let entry = seen.find((item) => item.instanceId === alert.instanceId);
    if (!entry) {
      const windowText = (await host.ui.isOpen('alert.html'))
        ? await host.ui.text('alert.html').catch(() => '')
        : '';
      entry = {
        instanceId: alert.instanceId,
        id: alert.id,
        title: alert.title?.key ?? null,
        description: alert.description?.key ?? null,
        text: windowText,
        firstSeen: now,
        lastSeen: now,
      };
      seen.push(entry);
    }
    entry.lastSeen = now;
  };
  const loop = (async () => {
    while (running) {
      await sample().catch(() => {});
      await sleep(intervalMs);
    }
  })();
  return {
    seen,
    ofId: (...ids) => seen.filter((entry) => ids.includes(entry.id)),
    async stop() {
      running = false;
      await loop;
      return seen;
    },
  };
}

const describeAlerts = (entries) =>
  entries.map((entry) => `${entry.id}「${brief(entry.text, 60)}」`).join('；') || '无';

const voiceState = (host) => host.bridge('window.pressay.voice.getState()', SURFACE);
const currentAlert = (host) =>
  host.bridge('window.pressay.alerts.get()', SURFACE).catch(() => null);
const countEvents = (events, name) => events.filter((event) => event.name === name).length;
const newHistory = async (t, since) =>
  (await t.history(20)).filter((entry) => Date.parse(entry.createdAt) >= since);

/** Events that end or cut a recording and were logged before the stop key. */
function endedBeforeStop(run) {
  return run.events
    .filter(
      (event) =>
        (TERMINAL_EVENTS.has(event.name) || event.name === 'voice.run.truncated') &&
        Date.parse(event.time) < (run.stoppedAt ?? Infinity),
    )
    .map((event) => event.name);
}

/** Samples the task phase every two seconds for `ms`; a recording in progress reads `sustained`. */
async function samplePhases(host, ms, samples) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const state = await voiceState(host).catch(() => null);
    samples.push({ at: Date.now(), phase: state?.phase ?? 'unreadable' });
    await sleep(Math.min(2_000, Math.max(0, until - Date.now())));
  }
}

/** Waits until the log since `mark` holds at least `count` events named `name`. */
async function waitForEvents(host, mark, name, count, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (countEvents(host.log.since(mark), name) >= count) return true;
    await sleep(250);
  }
  return false;
}

function buildLongCorpus(host, neededSeconds) {
  const corpus = buildSpeechFile(host, LONG_SENTENCES, { name: 'long-recording' });
  if (corpus.seconds < neededSeconds) {
    throw new Error(
      `long corpus is ${corpus.seconds.toFixed(0)} s, the case needs ${neededSeconds} s of continuous speech`,
    );
  }
  return corpus;
}

// --- cases ---------------------------------------------------------------------------------------

export const CASES = [
  {
    id: 'R11',
    title: 'Start while the backend is unreachable, then retry',
    async run(t) {
      const { host } = t;
      const original = '离线启动用例的原文';
      await host.editor.open(original);
      host.keys.caretToEnd();
      const before = host.editor.get();
      const clipboard = '离线启动用例剪贴板';
      host.pasteboard.setText(clipboard);
      await t.network.set('refuse');
      await sleep(OFFLINE_BEFORE_START_MS);
      const alerts = watchAlerts(host);
      const attempt = await t.voice({
        say: JIA,
        stop: false,
        // Do not wait out the phrase: the criterion is whether the task ends by itself at once.
        tail: -host.speech.render(JIA).seconds,
        timeout: OFFLINE_START_SETTLE_SECONDS,
        expectFrontmost: host.editorName,
      });
      await sleep(1_500);
      const shown = [...alerts.seen];
      const terminal = attempt.events.findLast((event) => TERMINAL_EVENTS.has(event.name));
      t.note('offline-attempt', {
        terminal: attempt.terminal,
        alerts: shown,
        capsule: await host.ui.text('capsule.html').catch(() => ''),
        phase: (await voiceState(host).catch(() => null))?.phase ?? null,
      });
      if (terminal) {
        const endedMs = Date.parse(terminal.time) - attempt.startedAt;
        const notice = shown.find(
          (entry) =>
            [ALERT.offline, ALERT.failed].includes(entry.id) &&
            /没有开始|未能完成|未保留/u.test(entry.text) &&
            !/录音已保留|已存入历史/u.test(entry.text),
        );
        t.check(
          '断网 15 秒后发起语音：约 1 秒内结束',
          endedMs <= OFFLINE_START_END_LIMIT_MS,
          `${terminal.name}，起键后 ${endedMs} ms`,
        );
        t.check('明确本次未保留', Boolean(notice), `通知：${describeAlerts(shown)}`);
        await sleep(3_000);
        t.check(
          '不写入',
          host.editor.get() === before && host.pasteboard.getText() === clipboard,
          brief(host.editor.get()),
        );
        const added = await newHistory(t, attempt.startedAt);
        t.check('不新增历史', added.length === 0, `新增 ${added.length} 条`);
      } else {
        // By source, a failed ticket request with the system still online does not end the task:
        // the desktop keeps recording locally and prepares backup recognition. The immediate
        // "not started" outcome is tied to the system reporting offline, which the proxy cannot do.
        const reason = `后端不可达但系统仍显示联网时，任务在 ${OFFLINE_START_SETTLE_SECONDS} 秒内没有自行结束（阶段 ${(await voiceState(host).catch(() => null))?.phase ?? '未知'}，通知：${describeAlerts(shown)}）；「没有开始」的即时收尾取决于系统离线信号，${VENDOR_LEG_REASON}`;
        t.skip('断网 15 秒后发起语音：约 1 秒内结束', reason);
        t.skip('明确本次未保留', reason);
        // The script ends the task itself with Esc, so its outcome proves nothing about writes.
        host.keys.escape();
        await sleep(2_000);
        t.skip('不写入', '任务未自行结束，脚本用 Esc 收尾，其后的状态不能代证');
        t.skip('不新增历史', '任务未自行结束，脚本用 Esc 收尾，其后的状态不能代证');
      }
      await alerts.stop();
      host.keys.release();

      await t.network.set('pass');
      await sleep(RETRY_AFTER_RESTORE_MS);
      await host.editor.open();
      const retryAlerts = watchAlerts(host);
      const retry = await t.voice({ say: YI, expectFrontmost: host.editorName, timeout: 30 });
      await sleep(1_500);
      const retryShown = await retryAlerts.stop();
      const text = host.editor.get();
      const added = await newHistory(t, retry.startedAt);
      t.check(
        '恢复联网 3 秒后发起新口述：正常交付一次',
        retry.outcome === 'inserted' &&
          text.length > 0 &&
          added.length === 1 &&
          added[0].text === text,
        `交付 ${retry.outcome}，新增历史 ${added.length} 条：${brief(text)}`,
      );
      const leftovers = retryShown.filter((entry) =>
        [...NETWORK_HINTS, ALERT.failed].includes(entry.id),
      );
      t.check(
        '不残留网络错误或旧任务内容',
        leftovers.length === 0 && !/会议室|周会/u.test(text),
        `通知：${describeAlerts(leftovers)}；正文：${brief(text)}`,
      );
      t.evidence('events.json', [...attempt.events, ...retry.events]);
      t.evidence('proxy.json', t.network.history);
    },
  },
  {
    id: 'R13',
    title: 'A minute without the backend while recording',
    async run(t) {
      const { host } = t;
      const neededSeconds =
        (LONG_OUTAGE_LEAD_MS + LONG_OUTAGE_MS + LONG_OUTAGE_RECOVER_MS) / 1000 + 4;
      const corpus = buildLongCorpus(host, neededSeconds);

      // First criterion: cut for a minute while speaking, restore, then stop.
      await host.editor.open();
      const alerts = watchAlerts(host);
      const phases = [];
      let cutAt = 0;
      let restoredAt = 0;
      let unchangedWhileRecording = true;
      const run = await t.voice({
        file: corpus.file,
        tail: -corpus.seconds,
        timeout: 60,
        expectFrontmost: host.editorName,
        afterStart: async () => {
          await sleep(LONG_OUTAGE_LEAD_MS);
          await t.network.set('refuse');
          cutAt = Date.now();
          await samplePhases(host, LONG_OUTAGE_MS, phases);
          await t.network.set('pass');
          restoredAt = Date.now();
          await samplePhases(host, LONG_OUTAGE_RECOVER_MS, phases);
        },
        beforeStop: () => {
          unchangedWhileRecording = host.editor.get() === '';
        },
      });
      await sleep(1_500);
      const shown = await alerts.stop();
      const text = host.editor.get();
      const early = endedBeforeStop(run);
      const wrongPhases = phases.filter((sample) => sample.phase !== 'sustained');
      t.check(
        '录音中断网约 1 分钟并持续说话：录音全程不中断',
        early.length === 0 && wrongPhases.length === 0 && unchangedWhileRecording,
        early.length || wrongPhases.length
          ? `停止前事件 ${early.join('、') || '无'}；非录音阶段采样 ${wrongPhases.map((sample) => sample.phase).join('、') || '无'}`
          : `断开 ${Math.round((restoredAt - cutAt) / 1000)} 秒，${phases.length} 次采样均在录音`,
      );
      const hints = shown.filter(
        (entry) =>
          [ALERT.offline, ALERT.speechReconnecting].includes(entry.id) &&
          entry.firstSeen >= cutAt &&
          entry.firstSeen <= restoredAt + 1_000,
      );
      if (hints.length > 0) t.pass('断网后显示网络提示', describeAlerts(hints));
      else {
        t.skip(
          '断网后显示网络提示',
          `只断后端时文字通道静默接续（channel_lost ${countEvents(run.events, 'voice.runtime.channel_lost')} 次），桌面的网络提示由系统离线事件或供应商流中断 5 秒触发；${VENDOR_LEG_REASON}`,
        );
      }
      const spokenSeconds = (run.stoppedAt - run.startedAt) / 1000;
      const coverage = sentenceCoverage(text, corpus.marks, spokenSeconds);
      const added = await newHistory(t, run.startedAt);
      t.check(
        '恢复联网后再停止：整段完整交付、不重复',
        run.outcome === 'inserted' &&
          coverage.missing.length === 0 &&
          coverage.repeated.length === 0 &&
          added[0]?.text === text,
        `交付 ${run.outcome}；已说完 ${coverage.spoken} 句，缺 ${coverage.missing.join('、') || '无'}，重复 ${coverage.repeated.join('、') || '无'}；${text.length} 字`,
      );
      t.check('历史只新增一条', added.length === 1, `新增 ${added.length} 条`);
      t.note('long-outage', {
        text,
        spokenSeconds,
        coverage,
        phases,
        alerts: shown,
        channelLost: countEvents(run.events, 'voice.runtime.channel_lost'),
        channelReconnected: countEvents(run.events, 'voice.runtime.channel_reconnected'),
        streamLost: countEvents(run.events, 'voice.runtime.speech_stream_lost'),
      });
      t.evidence('events-long-outage.json', run.events);

      // Second criterion: stop while the backend is still unreachable, and keep it unreachable.
      const original = '长断网用例的原文';
      await host.editor.open(original);
      host.keys.caretToEnd();
      const before = host.editor.get();
      const long = host.speech.render(LONG);
      let runId = null;
      const offline = await t.voice({
        file: long.file,
        tail: -long.seconds,
        timeout: 60,
        expectFrontmost: host.editorName,
        afterStart: async () => {
          await sleep(LONG_OUTAGE_LEAD_MS);
          runId = (await voiceState(host).catch(() => null))?.runId ?? null;
          await t.network.set('refuse');
          await sleep(STOP_OFFLINE_AFTER_CUT_MS);
        },
      });
      // Still unreachable: let any late step of the task play out before reading the outcome.
      await sleep(5_000);
      const afterText = host.editor.get();
      const kept = (await newHistory(t, offline.startedAt))[0] ?? null;
      const recordings = await host.bridge('window.pressay.recordings.list()');
      // The recording of a run carries the run's own identifier (`recordingStore.begin(runId)`).
      const recording =
        recordings.find((item) => item.id === runId || item.id === kept?.recordingId) ??
        recordings.find((item) => Date.parse(item.createdAt) >= offline.startedAt - 2_000) ??
        null;
      const quality = offline.events.find((event) => event.name === 'voice.runtime.result_ready')
        ?.attributes['voice.result_quality'];
      t.note('stop-while-offline', {
        terminal: offline.terminal,
        outcome: offline.outcome,
        quality: quality ?? null,
        history: kept,
        recording,
        document: afterText,
      });
      t.check(
        '断网中停止并保持断网：整理到期后保全已识别文字',
        Boolean(kept) && Boolean((kept.text || kept.transcript || '').trim()),
        kept
          ? `历史 ${kept.status}：${brief(kept.text || kept.transcript || '')}`
          : '历史没有本次记录',
      );
      if (recording) {
        t.pass('保全录音', `录音 ${recording.state}，${recording.sampleCount} 个采样`);
      } else if (offline.outcome === 'inserted') {
        t.skip(
          '保全录音',
          `只断后端时供应商识别正常收尾，应用把已识别原话直接写入（结果质量 ${quality ?? '未知'}），没有走到保全录音的分支；${VENDOR_LEG_REASON}`,
        );
      } else {
        t.fail('保全录音', '录音列表里没有本次任务的录音');
      }
      const claimsInserted = offline.outcome === 'inserted' || kept?.status === 'inserted';
      const reallyInserted =
        afterText !== before && Boolean(kept?.text) && afterText === before + kept.text;
      t.check(
        '不误报写入成功',
        claimsInserted ? reallyInserted : afterText === before,
        `交付判定 ${offline.outcome ?? offline.terminal ?? '无'}，历史状态 ${kept?.status ?? '无'}；正文${afterText === before ? '未变' : `变为：${brief(afterText)}`}`,
      );
      await t.network.set('pass');
      await sleep(RETRY_AFTER_RESTORE_MS);
      if (recording) {
        // Same request as the retry control of the history row (`recordings.recover(id, true)`).
        const retried = await host.bridge(
          `window.pressay.recordings.recover(${JSON.stringify(recording.id)}, true)`,
        );
        const row = (await t.history(20)).find((entry) => entry.id === kept?.id);
        // History retry re-recognises the whole recording through the file provider.
        const provider = retried?.ok ? null : await probeFileAsr(host.options);
        if (provider && !provider.available)
          t.skip(
            '恢复联网后可从历史重试',
            `重试结果 ${retried?.reason ?? '失败'}；历史重试走文件识别，${provider.detail}；须供应商可用时再判`,
          );
        else
          t.check(
            '恢复联网后可从历史重试',
            retried?.ok === true && Boolean(row?.text?.trim()),
            retried?.ok
              ? `重试后：${brief(row?.text ?? '')}`
              : `重试结果 ${retried?.reason ?? '失败'}`,
          );
      } else {
        t.skip('恢复联网后可从历史重试', '本轮没有保全下来的录音可重试，原因同「保全录音」');
      }
      t.evidence('events-stop-offline.json', offline.events);

      // Third criterion: the next dictation carries only its own content.
      await host.editor.open();
      const nextAlerts = watchAlerts(host);
      const next = await t.voice({ say: BING, expectFrontmost: host.editorName, timeout: 30 });
      await sleep(1_500);
      const nextShown = await nextAlerts.stop();
      const nextText = host.editor.get();
      const nextAdded = await newHistory(t, next.startedAt);
      const stale = /评审|原型|清单|门禁|报销/u.test(nextText);
      const hintsLeft = nextShown.filter((entry) => NETWORK_HINTS.includes(entry.id));
      t.check(
        '长断网任务结束后立即再次口述：只交付新内容一次',
        next.outcome === 'inserted' &&
          nextText.length > 0 &&
          nextAdded.length === 1 &&
          nextAdded[0].text === nextText,
        `交付 ${next.outcome}，新增历史 ${nextAdded.length} 条：${brief(nextText)}`,
      );
      t.check(
        '不夹带旧结果、不残留网络提示',
        !stale && hintsLeft.length === 0,
        `通知：${describeAlerts(hintsLeft)}；正文：${brief(nextText)}`,
      );
      t.skip('断网覆盖到识别供应商直连通路', VENDOR_LEG_REASON);
      t.evidence('events-next.json', next.events);
      t.evidence('proxy.json', t.network.history);
    },
  },
  {
    id: 'R16',
    title: 'Five reconnects within one recording',
    async run(t) {
      const { host } = t;
      const cycles = RECONNECT_CYCLES.length;
      // Enough speech for every cycle even when each resume takes the full wait.
      const corpus = buildLongCorpus(
        host,
        (RECONNECT_LEAD_MS + cycles * (SHORT_OUTAGE_MS + RECONNECT_SETTLE_MS + 6_000)) / 1000,
      );
      await host.editor.open();
      const alerts = watchAlerts(host);
      const phases = [];
      const rounds = [];
      let exhausted = false;
      const mark = host.log.mark();
      const startedAt = Date.now();
      const run = await t.voice({
        file: corpus.file,
        tail: -corpus.seconds,
        timeout: 60,
        expectFrontmost: host.editorName,
        afterStart: async () => {
          await sleep(RECONNECT_LEAD_MS);
          for (const [index, kind] of RECONNECT_CYCLES.entries()) {
            // Every outage has to fall on speech; stop cutting once the corpus is nearly spent.
            if ((Date.now() - startedAt) / 1000 > corpus.seconds - 12) {
              exhausted = true;
              break;
            }
            const cutAt = Date.now();
            await t.network.set(kind);
            await sleep(SHORT_OUTAGE_MS);
            await t.network.set('pass');
            const restoredAt = Date.now();
            const resumed = await waitForEvents(
              host,
              mark,
              'voice.runtime.channel_reconnected',
              index + 1,
              RECONNECT_WAIT_MS,
            );
            const events = host.log.since(mark);
            rounds.push({
              kind,
              cutAt,
              resumed,
              resumeMs: Date.now() - restoredAt,
              lost: countEvents(events, 'voice.runtime.channel_lost'),
              reconnected: countEvents(events, 'voice.runtime.channel_reconnected'),
            });
            const state = await voiceState(host).catch(() => null);
            phases.push({ at: Date.now(), phase: state?.phase ?? 'unreadable' });
            await sleep(RECONNECT_SETTLE_MS);
          }
        },
      });
      await sleep(1_500);
      const shown = await alerts.stop();
      if (exhausted) {
        throw new Error(
          `the corpus ran out after ${rounds.length} of ${cycles} outages; resumes took ${rounds.map((round) => round.resumeMs).join(', ')} ms`,
        );
      }
      const text = host.editor.get();
      const lost = countEvents(run.events, 'voice.runtime.channel_lost');
      const reconnected = countEvents(run.events, 'voice.runtime.channel_reconnected');
      const streamLost = countEvents(run.events, 'voice.runtime.speech_stream_lost');
      const streamReconnected = countEvents(run.events, 'voice.runtime.speech_stream_reconnected');
      const early = endedBeforeStop(run);
      const wrongPhases = phases.filter((sample) => sample.phase !== 'sustained');
      t.check(
        '同一次长段录音中反复断网并恢复 5 次：录音不截断',
        early.length === 0 && wrongPhases.length === 0 && rounds.every((round) => round.resumed),
        early.length || wrongPhases.length
          ? `停止前事件 ${early.join('、') || '无'}；非录音阶段 ${wrongPhases.map((sample) => sample.phase).join('、') || '无'}`
          : `各次恢复耗时 ${rounds.map((round) => `${round.kind} ${round.resumeMs} ms`).join('，')}`,
      );
      const resumedNotices = shown.filter((entry) => entry.id === ALERT.speechResumed).length;
      const reconnectingNotices = shown.filter(
        (entry) => entry.id === ALERT.speechReconnecting,
      ).length;
      t.check(
        '每次重连反馈只出现一次',
        lost === cycles &&
          reconnected === cycles &&
          resumedNotices === streamReconnected &&
          reconnectingNotices <= streamLost,
        `文字通道中断 ${lost} 次、接续 ${reconnected} 次（应各 ${cycles} 次）；供应商流中断 ${streamLost} 次、接续 ${streamReconnected} 次；「语音连接已恢复」${resumedNotices} 次，「正在重新连接」${reconnectingNotices} 次`,
      );
      if (streamReconnected === 0) {
        t.skip(
          '供应商流重连后的可见反馈只出现一次',
          `5 次中断都只落在文字通道上（接续静默、无可见提示），供应商流没有断过；${VENDOR_LEG_REASON}`,
        );
      }
      const spokenSeconds = (run.stoppedAt - run.startedAt) / 1000;
      const coverage = sentenceCoverage(text, corpus.marks, spokenSeconds);
      t.check(
        '内容无重复且断点至多缺几个字',
        run.outcome === 'inserted' &&
          coverage.missing.length === 0 &&
          coverage.repeated.length === 0,
        `交付 ${run.outcome}；已说完 ${coverage.spoken} 句，整句缺失 ${coverage.missing.join('、') || '无'}，重复 ${coverage.repeated.join('、') || '无'}`,
      );
      const added = await newHistory(t, run.startedAt);
      t.check(
        '历史只新增一条',
        added.length === 1 && added[0].text === text,
        `新增 ${added.length} 条`,
      );
      const rateLimited = run.events.filter(
        (event) =>
          event.name === 'voice.runtime.ticket_resolved' &&
          event.attributes['http.response.status_code'] === 429,
      ).length;
      const failed = countEvents(run.events, 'voice.run.failed');
      const quality = run.events.find((event) => event.name === 'voice.runtime.result_ready')
        ?.attributes['voice.result_quality'];
      const fallbackEvents = run.events.filter(
        (event) =>
          event.name === 'voice.runtime.recovery_decision' &&
          event.attributes['voice.recovery_outcome'] === 'raw_recovery',
      ).length;
      const badNotices = shown.filter((entry) =>
        [ALERT.failed, ALERT.rawDelivered, ALERT.quotaExhausted, ALERT.speechFallback].includes(
          entry.id,
        ),
      );
      t.check(
        '不误触发限流、启动失败或原话兜底',
        rateLimited === 0 &&
          failed === 0 &&
          fallbackEvents === 0 &&
          quality !== 'raw_recovery' &&
          badNotices.length === 0,
        `429 ${rateLimited} 次，失败 ${failed} 次，原话兜底 ${fallbackEvents} 次，结果质量 ${quality ?? '未知'}，通知：${describeAlerts(badNotices)}`,
      );
      t.skip('5 次断网覆盖到识别供应商直连通路', VENDOR_LEG_REASON);
      t.note('reconnects', { rounds, text, coverage, alerts: shown });
      t.evidence('events.json', run.events);
      t.evidence('proxy.json', t.network.history);
    },
  },
  {
    id: 'R20',
    title: 'Thirty seconds of speech over a weak backend link',
    async run(t) {
      const { host } = t;
      await host.editor.open();
      const alerts = watchAlerts(host);
      // The whole task runs on the weak link, the ticket request included.
      await t.network.set('throttle', {
        bytesPerSecond: WEAK_BYTES_PER_SECOND,
        latencyMs: WEAK_LATENCY_MS,
      });
      const run = await t.voice({ say: LONG, expectFrontmost: host.editorName, timeout: 60 });
      await sleep(1_500);
      const shown = await alerts.stop();
      await t.network.set('pass');
      const text = host.editor.get();
      const added = await newHistory(t, run.startedAt);
      t.check(
        '弱网（仅 Pressay 后端通路限速）下连续口述约 30 秒：停止后 20 秒内完整交付整理结果',
        run.outcome === 'inserted' &&
          run.deliveredMs !== null &&
          run.deliveredMs <= WEAK_DELIVERY_LIMIT_MS &&
          /评审/u.test(text) &&
          /逐条/u.test(text) &&
          added.length === 1 &&
          added[0].text === text,
        `交付 ${run.outcome}，停止到交付 ${run.deliveredMs} ms；${text.length} 字：${brief(text)}`,
      );
      const failures = shown.filter((entry) => entry.id === ALERT.failed);
      const failed = countEvents(run.events, 'voice.run.failed');
      t.check(
        '不误报失败',
        failed === 0 && failures.length === 0,
        `失败事件 ${failed} 次，通知：${describeAlerts(failures)}`,
      );
      t.skip('弱网覆盖到识别供应商直连通路', VENDOR_LEG_REASON);
      t.note('weak-link', {
        bytesPerSecond: WEAK_BYTES_PER_SECOND,
        latencyMs: WEAK_LATENCY_MS,
        deliveredMs: run.deliveredMs,
        alerts: shown,
        text,
      });
      t.evidence('events.json', run.events);
      t.evidence('proxy.json', t.network.history);
    },
  },
  {
    id: 'D17',
    title: 'Backup recognition notice appears once and stays dismissed',
    async run(t) {
      const { host } = t;
      const names = {
        shown: '已确认的语音任务启用备用识别：胶囊外出现「比平常花的时间更长……」',
        nonBlocking: '不阻塞操作',
        once: '同一任务只出现一次',
        kept: '未手动关闭时保持到任务结束后撤销',
        dismissed: '另一轮在该任务仍进行时主动关闭通知：同一任务不再弹出该通知',
      };
      // Trigger, by source: with the ticket request failing for good, main switches the run to the
      // local recording (`voice:start-requested` with `reason: 'grant_failed'`), the renderer reports
      // `speech_fallback_started` for a confirmed recording, and main posts the notice once per run.
      // The backend comes back before the stop so file recognition can fetch its grant and refine.
      const auth = await host.bridge('window.pressay.auth.getState()', SURFACE);
      if (!auth?.quotaBackupEnabled) {
        const reason =
          '当前账户的服务端未下发文件识别能力（speechFileCapabilities.enabled），备用识别无法进入整理；需在开发后端为测试账户启用后重跑';
        for (const name of Object.values(names)) t.skip(name, reason);
        return;
      }
      const long = host.speech.render(LONG);

      const round = async ({ dismiss }) => {
        await host.editor.open();
        const alerts = watchAlerts(host, 250);
        await t.network.set('refuse');
        let seenAfterMs = null;
        let dismissedAt = null;
        let frontWhileShown = null;
        const run = await t.voice({
          file: long.file,
          tail: -long.seconds,
          timeout: 90,
          expectFrontmost: host.editorName,
          afterStart: async () => {
            const startedAt = Date.now();
            while (Date.now() - startedAt < FALLBACK_NOTICE_WAIT_MS) {
              if (alerts.ofId(ALERT.speechFallback).length > 0) {
                seenAfterMs = Date.now() - startedAt;
                break;
              }
              await sleep(250);
            }
            await t.network.set('pass');
            if (seenAfterMs !== null) {
              frontWhileShown = host.frontmost();
              if (dismiss && (await currentAlert(host))?.id === ALERT.speechFallback) {
                // The close control of the notification window, as a person presses it.
                await host.ui.click('alert.html', '关闭通知');
                dismissedAt = Date.now();
              }
            }
            // Keep speaking to the end of the phrase so the task has content to refine.
            await sleep(Math.max(0, long.seconds * 1000 - (Date.now() - startedAt)));
          },
        });
        await sleep(2_000);
        const shown = await alerts.stop();
        const after = await currentAlert(host);
        return { run, shown, after, seenAfterMs, dismissedAt, frontWhileShown };
      };

      const first = await round({ dismiss: false });
      const notices = first.shown.filter((entry) => entry.id === ALERT.speechFallback);
      const notice = notices[0];
      t.note('first-round', {
        seenAfterMs: first.seenAfterMs,
        alerts: first.shown,
        terminal: first.run.terminal,
        outcome: first.run.outcome,
      });
      t.evidence('events-first.json', first.run.events);
      if (!notice) {
        t.fail(
          names.shown,
          `断开后端后 ${FALLBACK_NOTICE_WAIT_MS / 1000} 秒内没有出现备用识别通知；通知：${describeAlerts(first.shown)}`,
        );
        t.skip(names.nonBlocking, '通知未出现，无从判定');
        t.skip(names.once, '通知未出现，无从判定');
        t.skip(names.kept, '通知未出现，无从判定');
        t.skip(names.dismissed, '通知未出现，无从判定');
        return;
      }
      const refined = first.run.names.some(
        (name) => name === 'voice.runtime.result_ready' || name === 'voice.delivery.completed',
      );
      const provider = refined ? null : await probeFileAsr(t.host.options);
      if (provider && !provider.available && notice.text.includes('比平常花的时间更长')) {
        t.skip(
          names.shown,
          `起键后 ${first.seenAfterMs} ms 出现「${brief(notice.text, 60)}」，但${provider.detail}，备用识别得不到结果；须供应商可用时再判`,
        );
      } else
        t.check(
          names.shown,
          notice.text.includes('比平常花的时间更长') && refined,
          `起键后 ${first.seenAfterMs} ms 出现「${brief(notice.text, 60)}」；任务${refined ? '进入整理并得到结果' : `未得到结果（${first.run.terminal ?? '无终态'}）`}`,
        );
      t.check(
        names.nonBlocking,
        first.frontWhileShown === host.editorName &&
          !endedBeforeStop(first.run).length &&
          first.run.terminal !== null,
        `通知显示时前台为 ${first.frontWhileShown}；停止键照常生效，终态 ${first.run.terminal}`,
      );
      t.check(names.once, notices.length === 1, `出现 ${notices.length} 次`);
      t.check(
        names.kept,
        notice.lastSeen >= first.run.stoppedAt && first.after?.id !== ALERT.speechFallback,
        `最后一次看到在停止键后 ${notice.lastSeen - first.run.stoppedAt} ms；任务结束后当前通知 ${first.after?.id ?? '无'}`,
      );

      const second = await round({ dismiss: true });
      const again = second.shown.filter((entry) => entry.id === ALERT.speechFallback);
      t.note('second-round', {
        seenAfterMs: second.seenAfterMs,
        dismissedAt: second.dismissedAt,
        alerts: second.shown,
        terminal: second.run.terminal,
      });
      t.evidence('events-second.json', second.run.events);
      if (second.dismissedAt === null) {
        t.skip(names.dismissed, '第二轮通知没有出现或已不是当前通知，未能执行关闭');
      } else {
        const closed = again[0]?.lastSeen <= second.dismissedAt + 1_000;
        t.check(
          names.dismissed,
          again.length === 1 && closed && second.run.terminal !== null,
          `关闭后该通知${closed ? '消失' : '仍在显示'}，本任务内共出现 ${again.length} 次；任务终态 ${second.run.terminal}`,
        );
      }
      t.evidence('proxy.json', t.network.history);
    },
  },
];
