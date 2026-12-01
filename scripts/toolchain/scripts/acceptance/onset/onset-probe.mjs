#!/usr/bin/env node
/**
 * D18 Initial Protection for macOS Drivers and Evaluation.
 *
 * Play the test sentence at a predetermined offset using a speaker, press the synthesis shortcut, and then read the recording and final draft from Pressay's local history:
 * Align the recording with the reference voice at the end, and find the starting point of the voice in the recording file. The recording starts from `T_speak` for saving.
 * If the starting point is negative, the sentence begins before the microphone can actually hear the sound; samples with a non-negative starting point must be correctly identified.
 *
 * Prerequisites: onset-rig.swift has been compiled; TextEdit has an empty document; Pressay is logged in and the default Fn shortcut is used.
 * Usage: node onset-probe.mjs --rig "$TMPDIR/onset-rig" [--phrase qiu|qingshan] [--offsets 100,200,…] [--reps 3]
 *       [--profile Pressay] [--out result.json]
 * Read only the historical entries generated during this test; the output contains only the first word of each test sentence and the time delay, without exporting the recording.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const PHRASES = {
  qiu: { text: '邱老师说七号楼的电梯明天停用，请大家走东侧楼梯。', expected: '邱老师' },
  qingshan: { text: '青山绿水，请把明天上午的会议改到下午三点。', expected: '青山绿水' },
};

const { values } = parseArgs({
  options: {
    rig: { type: 'string' },
    phrase: { type: 'string', default: 'qiu' },
    offsets: { type: 'string', default: '100,200,300,400,500,600' },
    reps: { type: 'string', default: '3' },
    profile: { type: 'string', default: 'Pressay' },
    out: { type: 'string' },
  },
});
if (!values.rig) throw new Error('缺少 --rig：先按 macOS 验收手册编译 onset-rig.swift');
const phrase = PHRASES[values.phrase];
if (!phrase) throw new Error(`未知测试句：${values.phrase}`);

const osa = (script) => execFileSync('osascript', ['-e', script], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const accounts = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  values.profile,
  'accounts',
);

/** 16 kHz mono floating-point samples. */
function decode(file) {
  const bytes = execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-i',
    file,
    '-ac',
    '1',
    '-ar',
    '16000',
    '-f',
    'f32le',
    '-',
  ]);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}
/** 5 ms energy envelope. */
function envelope(samples) {
  const out = [];
  for (let start = 0; start + 80 <= samples.length; start += 80) {
    let sum = 0;
    for (let index = start; index < start + 80; index += 1) sum += samples[index] ** 2;
    out.push(Math.sqrt(sum / 80));
  }
  return out;
}
function correlation(a, b) {
  const mean = (values_) => values_.reduce((sum, value) => sum + value, 0) / values_.length;
  const ma = mean(a);
  const mb = mean(b);
  let top = 0;
  let left = 0;
  let right = 0;
  for (let index = 0; index < a.length; index += 1) {
    top += (a[index] - ma) * (b[index] - mb);
    left += (a[index] - ma) ** 2;
    right += (b[index] - mb) ** 2;
  }
  return top / Math.max(Math.sqrt(left * right), 1e-12);
}

const referenceFile = path.join(os.tmpdir(), `pressay-onset-${values.phrase}.wav`);
if (!fs.existsSync(referenceFile)) {
  const aiff = referenceFile.replace(/\.wav$/u, '.aiff');
  execFileSync('say', ['-v', 'Tingting', '-o', aiff, phrase.text]);
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-y',
    '-i',
    aiff,
    '-ar',
    '16000',
    '-ac',
    '1',
    referenceFile,
  ]);
}
const reference = envelope(decode(referenceFile));
const referencePeak = Math.max(...reference);
const onsetBin = reference.findIndex((value) => value > referencePeak * 0.05);
const log = (values_) => values_.map((value) => Math.log1p(value * 32768));

/** Starting point of speech in the recording file (ms, can be negative): Aligned with the segment after 0.85 s at the beginning, unaffected by missing sentence beginnings. */
function speechStartInFile(file) {
  const recorded = envelope(decode(file));
  const from = 170;
  const to = Math.min(705, reference.length);
  let best = { score: -1, offset: 0 };
  for (let offset = -150; offset <= 150; offset += 1) {
    if (from + offset < 0 || to + offset > recorded.length) continue;
    const score = correlation(
      log(reference.slice(from, to)),
      log(recorded.slice(from + offset, to + offset)),
    );
    if (score > best.score) best = { score, offset };
  }
  return {
    speechInFileMs: (onsetBin + best.offset) * 5,
    correlation: Math.round(best.score * 100) / 100,
  };
}

/** Local History: The current version is stored in account.sqlite (open for read-only), while the older versions are in history.jsonl. Original transcription takes precedence. */
function historyEntries() {
  if (!fs.existsSync(accounts)) return [];
  return fs.readdirSync(accounts).flatMap((account) => {
    const dir = path.join(accounts, account);
    const database = path.join(dir, 'account.sqlite');
    if (fs.existsSync(database)) {
      const json = execFileSync(
        'sqlite3',
        [
          '-readonly',
          '-json',
          database,
          'select id, createdAt, transcript, text, audio_local_path as audio from history where audio_local_path is not null',
        ],
        { encoding: 'utf8' },
      );
      return (json.trim() ? JSON.parse(json) : []).map((row) => ({
        recordingId: row.audio,
        text: row.transcript || row.text,
        audio: path.join(dir, row.audio),
      }));
    }
    const file = path.join(dir, 'history.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.recordingId)
      .map((entry) => ({
        ...entry,
        audio: path.join(dir, 'recordings', entry.recordingId, 'audio.ogg'),
      }));
  });
}

const offsets = values.offsets.split(',').map(Number);
const rows = [];
for (let rep = 0; rep < Number(values.reps); rep += 1) {
  for (const delayMs of offsets) {
    osa(
      'tell application "TextEdit"\nif (count of documents) = 0 then make new document\nset text of document 1 to ""\nactivate\nend tell',
    );
    await sleep(800);
    const before = new Set(historyEntries().map((entry) => entry.recordingId));
    const rig = JSON.parse(
      execFileSync(
        values.rig,
        ['tap', String(delayMs), referenceFile, String(onsetBin * 5), 'fn'],
        { encoding: 'utf8' },
      )
        .trim()
        .split('\n')
        .at(-1),
    );
    let entry;
    for (let waited = 0; waited < 20_000 && !entry; waited += 500) {
      await sleep(500);
      // Historical lines to be filled in before transcription: Score will be given only after there is text and the recording is completed.
      entry = historyEntries().find(
        (item) => !before.has(item.recordingId) && item.text && fs.existsSync(item.audio),
      );
    }
    const row = { delayMs, rep, inputStartMs: rig.inputStartMs, error: rig.error };
    if (entry) {
      await sleep(1_000);
      Object.assign(row, speechStartInFile(entry.audio));
      row.head = String(entry.text ?? '').slice(0, phrase.expected.length + 2);
      row.ok = String(entry.text ?? '').startsWith(phrase.expected);
      row.afterSpeak = row.speechInFileMs >= 0;
    }
    rows.push(row);
    console.log(JSON.stringify(row));
    await sleep(2_500);
  }
}

const judged = rows.filter((row) => row.afterSpeak);
const failures = judged.filter((row) => !row.ok);
const summary = {
  phrase: values.phrase,
  runs: rows.length,
  afterSpeak: judged.length,
  failuresAfterSpeak: failures.length,
  earliestAfterSpeakDelayMs: judged.length ? Math.min(...judged.map((row) => row.delayMs)) : null,
  pass:
    judged.length > 0 &&
    failures.length === 0 &&
    rows.every((row) => row.speechInFileMs !== undefined),
};
console.log(JSON.stringify(summary));
if (values.out) fs.writeFileSync(values.out, JSON.stringify({ summary, rows }, null, 2));
process.exitCode = summary.pass ? 0 : 1;
