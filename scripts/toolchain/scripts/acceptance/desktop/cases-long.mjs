/**
 * Desktop acceptance cases about the length and the edges of a recording: the full-length task
 * through the dictation entry (D19) and the translation entry (C13), and the start/stop boundary
 * with real acoustics (D13).
 *
 * D19 and C13 use the file microphone, so nothing is played aloud. D13 plays speech through the
 * loudspeaker into the real microphone and only runs with `--speaker`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { brief } from '../report.mjs';
import { sleep } from './host-shared.mjs';

// Recording duration contract, from packages/contracts/src/common/run-phase.generated.ts.
const WARNING_AT_S = 480;
const URGENT_AT_S = 530;
const MAX_RUN_S = 540;
/** Slack for polling, the debugging round trip, and the log timestamp. */
// UNVERIFIED: the tolerance has not been calibrated on a real run; samples are stamped by this
// process and the zero point is the log time of the `sustained` phase change.
const TOLERANCE_S = 1.5;

const TERMINAL_EVENTS = new Set([
  'voice.delivery.completed',
  'voice.delivery.aborted',
  'voice.run.failed',
  'voice.run.cancelled',
  'voice.run.empty',
  'voice.run.discarded',
  'voice.run.aborted',
]);
/** Notices that are not about this run going wrong (shared/alerts.ts). */
const BENIGN_ALERTS = new Set([
  'quota.low',
  'update.ready',
  'teach.idle',
  'teach.hold-hint',
  'run.finishing',
  'account.beta-pro-activated',
  'account.handoff-expired',
]);
const CLIPBOARD_SENTINEL = '长任务用例剪贴板原内容';
const HAN_RUN = /\p{Script=Han}{2,}/gu;
const latinShare = (text) => {
  const letters = [...text].filter((char) => /\p{L}/u.test(char));
  return letters.length === 0
    ? 0
    : letters.filter((char) => /[A-Za-z]/u.test(char)).length / letters.length;
};
const occurrences = (text, part) => (part ? text.split(part).length - 1 : 0);
const clock = (seconds) =>
  `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;

// --- corpus ----------------------------------------------------------------------------------

const CORPUS_VERSION = 1;
const GAP_S = 0.35;
const MARKERS = {
  start: { text: '开场标记是蓝色灯塔。', words: ['蓝色', '灯塔'] },
  middle: { text: '中段标记是银色火车。', words: ['银色', '火车'] },
  end: { text: '收尾标记是金色风筝。', words: ['金色', '风筝'] },
  // Spoken after the automatic stop; it is recorded as an observation only.
  after: { text: '超时标记是红色雨伞。', words: ['红色', '雨伞'] },
};
const FILLERS = [
  '项目组在周一上午同步了上周的进度。',
  '设计同学更新了引导流程的原型。',
  '测试同学整理了断网场景的记录。',
  '市场部确认了下个月的宣传时间。',
  '客服团队汇总了用户提出的问题。',
  '后端同学排查了一次接口超时。',
  '大家约定周三之前提交问题清单。',
  '运营同学准备了新版本的说明。',
  '产品经理补充了两条验收标准。',
  '财务同事核对了本季度的预算。',
  '前端同学修复了设置页的排版。',
  '团队决定周五下午做一次复盘。',
];

// UNVERIFIED: the chunk layout of the files `say` writes has not been inspected; the reader walks
// the chunks instead of assuming a 44-byte header.
/** Reads the format and the sample bytes of a PCM WAV file; tolerates extra chunks. */
function readPcm(file) {
  const bytes = readFileSync(file);
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error(`${file} is not a WAV file`);
  }
  let format = null;
  let data = null;
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const id = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = {
        tag: bytes.readUInt16LE(body),
        channels: bytes.readUInt16LE(body + 2),
        rate: bytes.readUInt32LE(body + 4),
        bits: bytes.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      // A streamed writer may leave the size at zero or at the maximum; the samples then run to the end.
      const length = size === 0 || body + size > bytes.length ? bytes.length - body : size;
      data = bytes.subarray(body, body + length);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!format || !data) throw new Error(`${file} has no fmt or data chunk`);
  return { format, data };
}

/** Writes one PCM WAV file from sample buffers that share `format`. */
function writePcm(file, format, buffers) {
  const length = buffers.reduce((sum, buffer) => sum + buffer.length, 0);
  const blockAlign = (format.channels * format.bits) / 8;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(format.channels, 22);
  header.writeUInt32LE(format.rate, 24);
  header.writeUInt32LE(format.rate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(format.bits, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(length, 40);
  writeFileSync(file, Buffer.concat([header, ...buffers]));
}

/**
 * Builds (once per voice) a corpus longer than the recording limit: numbered sentences rendered
 * one by one and joined into a single file, with a marker at the start, in the middle, just
 * before the automatic stop, and one after it. Returns the file and where each sentence falls.
 */
function buildCorpus(host) {
  const directory = path.join(host.options.workDir, 'corpus');
  mkdirSync(directory, { recursive: true });
  const stem = `long-v${CORPUS_VERSION}-${String(host.options.voice).replace(/[^\w-]/gu, '_')}`;
  const file = path.join(directory, `${stem}.wav`);
  const planFile = path.join(directory, `${stem}.json`);
  if (existsSync(file) && existsSync(planFile)) {
    return { file, ...JSON.parse(readFileSync(planFile, 'utf8')) };
  }
  // Both hosts render 48 kHz mono 16-bit little-endian PCM (`say --data-format=LEI16@48000`,
  // SpeechAudioFormatInfo(48000, Sixteen, Mono)); the first sentence fixes the format and every
  // other sentence must match it.
  let format = null;
  let seconds = 0;
  let number = 0;
  const buffers = [];
  const plan = [];
  const add = (text, marker = null) => {
    const pcm = readPcm(host.speech.render(text).file);
    if (pcm.format.tag !== 1)
      throw new Error(`speech render is not PCM (format ${pcm.format.tag})`);
    format ??= pcm.format;
    if (
      pcm.format.channels !== format.channels ||
      pcm.format.rate !== format.rate ||
      pcm.format.bits !== format.bits
    ) {
      throw new Error(`speech renders differ in format: ${JSON.stringify([format, pcm.format])}`);
    }
    const bytesPerSecond = (format.rate * format.channels * format.bits) / 8;
    const blockAlign = (format.channels * format.bits) / 8;
    const gap = Buffer.alloc(Math.round(GAP_S * format.rate) * blockAlign);
    const duration = pcm.data.length / bytesPerSecond;
    plan.push({ text, marker, from: seconds, to: seconds + duration });
    buffers.push(pcm.data, gap);
    seconds += duration + gap.length / bytesPerSecond;
  };
  const fillUntil = (limit) => {
    while (seconds < limit) {
      number += 1;
      add(`第${number}句，${FILLERS[number % FILLERS.length]}`);
    }
  };
  add(MARKERS.start.text, 'start');
  fillUntil(MAX_RUN_S / 2 - 8);
  add(MARKERS.middle.text, 'middle');
  fillUntil(MAX_RUN_S - 22);
  add(MARKERS.end.text, 'end');
  const end = plan.at(-1);
  if (end.to > MAX_RUN_S - 4) {
    throw new Error(`the end marker finishes at ${end.to.toFixed(1)} s, too close to the stop`);
  }
  fillUntil(MAX_RUN_S + 8);
  add(MARKERS.after.text, 'after');
  fillUntil(MAX_RUN_S + 22);
  if (seconds < MAX_RUN_S + 20) throw new Error(`corpus is only ${seconds.toFixed(1)} s long`);
  writePcm(file, format, buffers);
  const summary = {
    seconds,
    sentences: plan.length,
    markers: plan.filter((entry) => entry.marker),
  };
  writeFileSync(planFile, JSON.stringify(summary, null, 2));
  return { file, ...summary };
}

// --- full-length task --------------------------------------------------------------------------

/** What the capsule shows right now; the selectors are those of renderer/shared/transcribe-pill.tsx. */
const CAPSULE_PROBE = `(() => {
  const pill = document.querySelector('[data-testid="capsule-pill"]');
  const notice = document.querySelector('.cmp-transcribe-duration');
  const style = notice ? getComputedStyle(notice) : null;
  return {
    presentation: pill ? pill.dataset.presentation : null,
    clock: notice ? notice.textContent : null,
    urgency: notice ? notice.dataset.urgency : null,
    label: notice ? notice.getAttribute('aria-label') : null,
    color: style ? style.color : null,
    weight: style ? style.fontWeight : null,
  };
})()`;

/**
 * Starts a task through `mode`, never stops it, and watches the capsule and the diagnostic log
 * until the application stops the recording itself and delivers. Emits the timing checks shared
 * by D19 and C13 and returns what the delivery checks need.
 */
async function runFullLength(t, { mode, targetLanguage }) {
  const { host } = t;
  const corpus = buildCorpus(host);
  t.note('corpus', corpus);
  const historyBefore = new Set((await t.history(30)).map((entry) => entry.id));
  host.pasteboard.setText(CLIPBOARD_SENTINEL);
  await host.editor.open();
  host.keys.release();
  if (host.frontmost() !== host.editorName) {
    throw new Error(`frontmost application is ${host.frontmost()}, expected ${host.editorName}`);
  }
  host.speech.load(corpus.file);
  const mark = host.log.mark();
  const pressedAt = Date.now();
  host.keys[mode === 'dictation' ? 'voice' : mode]();

  if (targetLanguage) {
    await sleep(600);
    const state = await host.bridge('window.pressay.voice.getState()');
    if (state.outputLanguage !== targetLanguage) {
      // Only the capsule may switch the target, exactly as its language chip does.
      const switched = await host.bridge(
        `window.pressay.voice.selectTranslationLanguage(${JSON.stringify(state.runId)}, ${JSON.stringify(targetLanguage)})`,
        'capsule.html',
      );
      if (!switched) throw new Error(`capsule refused translation target ${targetLanguage}`);
    }
  }

  const phaseChange = (event, phase) =>
    event.name === 'voice.run.phase.changed' && event.attributes['voice.current_phase'] === phase;
  const leftRecording = (event) =>
    event.name === 'voice.run.phase.changed' &&
    event.attributes['voice.previous_phase'] === 'sustained';
  const samples = [];
  const alerts = [];
  let events = [];
  let lastLogRead = 0;
  let lastAlertRead = 0;
  const sample = async () => {
    const asked = Date.now();
    const seen = await host.bridge(CAPSULE_PROBE, 'capsule.html').catch(() => null);
    // The page may be gone or still loading; an absent sample is not a sample of "no notice".
    if (seen) samples.push({ at: Math.round((asked + Date.now()) / 2), ...seen });
  };
  const readAlert = async () => {
    lastAlertRead = Date.now();
    const alert = await host.bridge('window.pressay.alerts.get()').catch(() => null);
    if (alert && !alerts.some((entry) => entry.instanceId === alert.instanceId)) {
      alerts.push({ at: Date.now(), id: alert.id, instanceId: alert.instanceId });
    }
  };

  // Recording: sparse polling until shortly before the warning, then several samples a second.
  // UNVERIFIED: that the capsule page keeps answering over the debugging port at this rate for the
  // whole recording, and that `window.pressay.alerts.get()` answers from the hub page.
  const fastFrom = (WARNING_AT_S - 12) * 1000;
  const giveUpAt = (MAX_RUN_S + 30) * 1000;
  for (;;) {
    const sincePress = Date.now() - pressedAt;
    const fast = sincePress >= fastFrom;
    await sample();
    if (Date.now() - lastLogRead >= (fast ? 1000 : 5000)) {
      lastLogRead = Date.now();
      events = host.log.since(mark);
      if (events.some(leftRecording) || events.some((event) => TERMINAL_EVENTS.has(event.name))) {
        break;
      }
      if (sincePress > 15_000 && !events.some((event) => phaseChange(event, 'sustained'))) {
        throw new Error('the recording did not start within 15 s of the shortcut');
      }
    }
    if (Date.now() - lastAlertRead >= (fast ? 1000 : 10_000)) await readAlert();
    if (sincePress > giveUpAt) break;
    await sleep(fast ? 180 : 5000);
  }
  // A few more samples so the capsule's refining state right after the stop is on record.
  for (let extra = 0; extra < 12; extra += 1) {
    await sample();
    await sleep(200);
  }
  const stillRecording = !events.some(leftRecording);
  if (stillRecording) {
    // Never leave a runaway recording behind; the checks below report the missing stop.
    host.keys.escape();
  }

  // Refining and delivery.
  const waitFrom = Date.now();
  while (Date.now() - waitFrom < 240_000) {
    events = host.log.since(mark);
    if (events.some((event) => TERMINAL_EVENTS.has(event.name))) break;
    await readAlert();
    await sleep(1000);
  }
  await sleep(1500);
  await readAlert();
  events = host.log.since(mark);
  host.keys.release();
  t.evidence('events.json', events);
  t.evidence('capsule-samples.json', samples);

  const sustained = events.find((event) => phaseChange(event, 'sustained'));
  const stop = events.find(leftRecording);
  const zero = sustained ? Date.parse(sustained.time) : null;
  const offset = (at) => (zero === null ? null : (at - zero) / 1000);
  const stopAt = stop ? Date.parse(stop.time) : null;
  const recording = samples.filter((entry) => stopAt === null || entry.at <= stopAt);
  const noticed = recording.filter((entry) => entry.clock !== null);
  const remaining = (entry) => {
    const match = /^(\d+):(\d{2})$/u.exec(entry.clock ?? '');
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };

  if (!sustained || stillRecording) {
    const reason = !sustained
      ? '日志里没有进入录音阶段的记录'
      : `录音到 ${clock((Date.now() - zero) / 1000)} 仍未自动停止，脚本已取消本次任务`;
    for (const name of [
      '08:00 出现剩余时间预警',
      '桌面从 08:00 开始逐秒倒数',
      '08:50 倒计时强化',
      '09:00 自动停止录音并进入整理',
      '无错误提示',
    ]) {
      t.fail(name, reason);
    }
  } else {
    const first = noticed[0];
    t.check(
      '08:00 出现剩余时间预警',
      Boolean(first) &&
        first.urgency === 'warning' &&
        Math.abs(offset(first.at) - WARNING_AT_S) <= TOLERANCE_S,
      first
        ? `首次出现于 ${clock(offset(first.at))}，显示 ${first.clock}（${first.urgency}）`
        : '录音期间胶囊从未显示剩余时间',
    );

    // First sighting of each remaining-seconds value. The last second may never show: the
    // main process stops at T_confirm + 540 s, slightly before the renderer's own clock does.
    const firstSeen = new Map();
    let rising = null;
    let previous = Infinity;
    for (const entry of noticed) {
      const value = remaining(entry);
      if (value === null) continue;
      if (value > previous) rising ??= `${previous} 秒之后又显示 ${value} 秒`;
      previous = value;
      if (!firstSeen.has(value)) firstSeen.set(value, entry.at);
    }
    const expected = Array.from({ length: 59 }, (_, index) => 60 - index);
    const missing = expected.filter((value) => !firstSeen.has(value));
    const uneven = expected
      .slice(1)
      .filter((value) => firstSeen.has(value) && firstSeen.has(value + 1))
      .map((value) => ({ value, gap: (firstSeen.get(value) - firstSeen.get(value + 1)) / 1000 }))
      .filter(({ gap }) => gap < 0.5 || gap > 1.5);
    t.check(
      '桌面从 08:00 开始逐秒倒数',
      missing.length === 0 && uneven.length === 0 && rising === null,
      [
        missing.length ? `没有出现的秒数：${missing.join('、')}` : '',
        uneven.length
          ? `间隔不是一秒：${uneven.map(({ value, gap }) => `${value} 秒处 ${gap.toFixed(2)} 秒`).join('、')}`
          : '',
        rising ?? '',
      ]
        .filter(Boolean)
        .join('；') || `60 到 2 秒逐秒出现，共 ${noticed.length} 个采样`,
    );

    const urgent = noticed.find((entry) => entry.urgency === 'urgent');
    const lastWarning = noticed.findLast(
      (entry) => entry.urgency === 'warning' && (!urgent || entry.at < urgent.at),
    );
    // The emphasis is the stronger colour and weight of `[data-urgency='urgent']` in
    // renderer/shared/overlay.css.
    const emphasised =
      Boolean(urgent && lastWarning) &&
      (urgent.color !== lastWarning.color || urgent.weight !== lastWarning.weight);
    t.check(
      '08:50 倒计时强化',
      Boolean(urgent) && Math.abs(offset(urgent.at) - URGENT_AT_S) <= TOLERANCE_S && emphasised,
      urgent
        ? `强化首次出现于 ${clock(offset(urgent.at))}，显示 ${urgent.clock}；样式 ${lastWarning?.color}/${lastWarning?.weight} → ${urgent.color}/${urgent.weight}`
        : '倒计时始终没有进入强化状态',
    );

    // The hard stop is armed at T_confirm, which lies between the key press and the sustained
    // phase; the stop must fall 540 s after a moment inside that window.
    const fromSustained = offset(stopAt);
    const fromPress = (stopAt - pressedAt) / 1000;
    const refiningShown = samples.some(
      (entry) => entry.at >= stopAt && entry.presentation === 'refining',
    );
    t.check(
      '09:00 自动停止录音并进入整理',
      fromSustained <= MAX_RUN_S + TOLERANCE_S &&
        fromPress >= MAX_RUN_S - TOLERANCE_S &&
        stop.attributes['voice.current_phase'] === 'refining' &&
        refiningShown,
      `自录音开始 ${clock(fromSustained)}（自按键 ${clock(fromPress)}）停止，阶段 → ${stop.attributes['voice.current_phase']}，胶囊${refiningShown ? '显示整理中' : '未采到整理状态'}`,
    );

    const errors = events
      .filter((event) =>
        ['voice.run.failed', 'voice.run.truncated', 'voice.runtime.watchdog_expired'].includes(
          event.name,
        ),
      )
      .map((event) => event.name);
    // Delivery notices belong to the delivery criterion below.
    const notices = alerts
      .filter((alert) => !BENIGN_ALERTS.has(alert.id) && !alert.id.startsWith('delivery.'))
      .map((alert) => alert.id);
    t.check(
      '无错误提示',
      errors.length === 0 && notices.length === 0,
      [...errors, ...notices.map((id) => `通知 ${id}`)].join('、') || '',
    );
  }
  t.note(
    'alerts',
    alerts.map((alert) => ({ ...alert, at: offset(alert.at) })),
  );

  // Delivery and history.
  const text = host.editor.get();
  const completed = events.filter((event) => event.name === 'voice.delivery.completed');
  const outcome = completed[0]?.attributes['voice.delivery_outcome'] ?? null;
  const fresh = (await t.history(30)).filter((entry) => !historyBefore.has(entry.id));
  const retention = (await t.preferences()).historyRetention;
  t.note('document', text);
  t.note('history-new', fresh);
  // Content completeness is judged by the server-side regressions; where the markers ended up is
  // kept as an observation only.
  t.note(
    'markers-in-result',
    Object.fromEntries(
      Object.entries(MARKERS).map(([name, marker]) => [
        name,
        marker.words.filter((word) => text.includes(word)),
      ]),
    ),
  );
  return { text, completed, outcome, fresh, retention, events };
}

/** The delivery criteria D19 and C13 share: written once, one new history entry, same text. */
function checkDelivery(t, run, { inputMode, kind, written }) {
  const terminal = run.events.findLast((event) => TERMINAL_EVENTS.has(event.name))?.name;
  t.check(
    written,
    run.completed.length === 1 &&
      run.outcome === 'inserted' &&
      run.text.length > 0 &&
      !run.text.includes(CLIPBOARD_SENTINEL) &&
      // A second paste of the same result would repeat its opening.
      occurrences(run.text, run.text.slice(0, 40)) === 1,
    `交付判定 ${run.outcome ?? `无（终态 ${terminal ?? '无'}）`}，交付事件 ${run.completed.length} 次，草稿 ${run.text.length} 字：${brief(run.text, 80)}`,
  );
  if (run.retention === 'never') {
    t.fail(
      `历史只新增一条${kind}记录`,
      '本机历史保留设置为「从不」，不满足本用例的准备条件；开启历史保留后重跑',
    );
    t.fail('历史正文与实际写入逐字一致', '同上，没有历史记录可对照');
    return;
  }
  t.check(
    `历史只新增一条${kind}记录`,
    run.fresh.length === 1 && run.fresh[0].inputMode === inputMode,
    `新增 ${run.fresh.length} 条：${run.fresh.map((entry) => `${entry.inputMode}/${entry.status}`).join('、') || '无'}`,
  );
  t.check(
    '历史正文与实际写入逐字一致',
    run.fresh.length === 1 && run.fresh[0].text === run.text && run.text.length > 0,
    `历史 ${run.fresh[0]?.text.length ?? 0} 字，草稿 ${run.text.length} 字`,
  );
}

// --- D13 -----------------------------------------------------------------------------------------

// UNVERIFIED: that the recogniser writes these marker words exactly this way through a
// loudspeaker; a homophone spelling would hide a leak of the first or the third sentence.
// Marker words are everyday nouns the recogniser writes one way, and no word is shared between
// sentences.
const BOUNDARY = {
  before: { text: '长颈鹿在动物园里吃苹果。', words: ['长颈鹿', '动物园', '苹果'] },
  during: { text: '向日葵开在火车站的旁边。', words: ['向日葵', '火车站'] },
  after: { text: '潜水艇停在图书馆的门口。', words: ['潜水艇', '图书馆', '门口'] },
};
const BOUNDARY_CHECKS = [
  '结果包含有效录音期间的内容',
  '结果不混入开始前的声音',
  '结果不混入停止后的声音',
];

export const CASES = [
  {
    id: 'D19',
    title: 'Nine-minute dictation and complete delivery',
    async run(t) {
      const run = await runFullLength(t, { mode: 'dictation' });
      checkDelivery(t, run, {
        inputMode: 'dictation',
        kind: '口述',
        written: '整理完成后结果在目标草稿中写入一次',
      });
    },
  },
  {
    id: 'C13',
    title: 'Nine-minute translation and complete delivery',
    async run(t) {
      // The corpus is Chinese; English is a target whose script cannot be confused with it.
      const target = 'en-US';
      await t.setTranslationLanguages([target]);
      const run = await runFullLength(t, { mode: 'translate', targetLanguage: target });
      checkDelivery(t, run, {
        inputMode: 'translation',
        kind: '翻译',
        written: '整理完成后目标草稿只写入一次译文',
      });
      const han = run.text.match(HAN_RUN) ?? [];
      t.check(
        '全文使用所选目标语言',
        run.text.length > 0 && latinShare(run.text) > 0.9 && han.length === 0,
        han.length
          ? `译文里仍有 ${han.length} 处中文：${brief(han.slice(0, 5).join('、'), 80)}`
          : `拉丁字母占比 ${(latinShare(run.text) * 100).toFixed(1)}%`,
      );
    },
  },
  {
    id: 'D13',
    title: 'Recording start and stop boundaries',
    /**
     * Real acoustics: three sentences leave the loudspeaker and reach the built-in microphone,
     * one before the shortcut, one while recording, one after the stop. The room must be quiet
     * (any other voice lands in the result) and the caller must hold the loudspeaker lock for
     * the whole case, so no other acceptance run plays or listens at the same time.
     */
    async run(t) {
      const { host } = t;
      if (!host.options.speaker) {
        for (const name of BOUNDARY_CHECKS) {
          t.skip(
            name,
            '本轮未带 --speaker：此判据必须经扬声器真实外放并由真实麦克风采音，文件麦克风从开录才出声，判不了起止边界',
          );
        }
        return;
      }
      const rendered = Object.fromEntries(
        Object.entries(BOUNDARY).map(([name, sentence]) => [
          name,
          host.speech.render(sentence.text).file,
        ]),
      );
      await host.relaunch({ microphone: 'real' });
      // The application mutes the output device while it records when this setting is on; the
      // middle sentence would never leave the loudspeaker.
      const settings = await host.bridge('window.pressay.settings.get()');
      const muted = settings.device?.muteBackgroundAudio === true;
      const setMute = (value) =>
        host.bridge(
          `window.pressay.settings.update({ device: { muteBackgroundAudio: ${value} } })`,
        );
      if (muted) await setMute(false);
      let events = [];
      let startedAt = 0;
      try {
        await host.editor.open();
        host.keys.release();
        host.speaker.play(rendered.before);
        await sleep(500);
        const mark = host.log.mark();
        startedAt = Date.now();
        host.keys.voice();
        const recording = await host.ui.wait(
          async () => (await host.bridge('window.pressay.voice.getState()')).phase === 'sustained',
          10,
          150,
        );
        if (!recording) throw new Error('the recording did not start with the real microphone');
        await sleep(800);
        host.speaker.play(rendered.during);
        await sleep(900);
        host.keys.voice();
        host.speaker.play(rendered.after);
        const waitFrom = Date.now();
        while (Date.now() - waitFrom < 45_000) {
          await sleep(300);
          events = host.log.since(mark);
          if (events.some((event) => TERMINAL_EVENTS.has(event.name))) break;
        }
        await sleep(900);
        events = host.log.since(mark);
        host.keys.release();
      } finally {
        if (muted) await setMute(true).catch(() => {});
      }
      t.evidence('events.json', events);
      const document = host.editor.get();
      const entry =
        (await t.history(3)).find((item) => Date.parse(item.createdAt) >= startedAt) ?? null;
      // The refined result is what the criterion is about; the raw transcript is kept as evidence.
      const result = `${document}\n${entry?.text ?? ''}`;
      t.note('document', document);
      t.note('history', entry);
      const found = (sentence) => sentence.words.filter((word) => result.includes(word));
      const during = found(BOUNDARY.during);
      const terminal = events.findLast((event) => TERMINAL_EVENTS.has(event.name))?.name;
      t.check(
        BOUNDARY_CHECKS[0],
        during.length > 0,
        during.length > 0
          ? `命中 ${during.join('、')}：${brief(result.trim())}`
          : `结果里没有录音期间那句的标记词（终态 ${terminal ?? '无'}）：${brief(result.trim())}`,
      );
      if (during.length === 0) {
        // Without the recorded sentence there is no result whose boundaries could be judged.
        const reason = '本轮没有得到含录音期间内容的结果，边界无从判定；上一条判据已记失败';
        t.skip(BOUNDARY_CHECKS[1], reason);
        t.skip(BOUNDARY_CHECKS[2], reason);
        return;
      }
      const before = found(BOUNDARY.before);
      const after = found(BOUNDARY.after);
      t.check(
        BOUNDARY_CHECKS[1],
        before.length === 0,
        before.length ? `混入开始前那句的 ${before.join('、')}` : '',
      );
      t.check(
        BOUNDARY_CHECKS[2],
        after.length === 0,
        after.length ? `混入停止后那句的 ${after.join('、')}` : '',
      );
    },
  },
];
