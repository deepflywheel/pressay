/**
 * More shared mobile acceptance cases: delivery into a search box (D3), recording across the lock
 * screen (D5), a microphone taken over by another application (D9), history copy, filters and
 * deletion (H2), keyboard configuration and switching (K2) and the mobile version admission (I8).
 * They only talk to the host described in `host-contract.md`; a missing capability marks the
 * criteria it would judge as not judged with the host's reason.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brief } from '../report.mjs';
import {
  CHAT_HOST,
  ENGLISH,
  compact,
  holdTo,
  lack,
  must,
  speak,
  stays,
  tabPages,
  unavailable as limited,
  until,
  withTargets,
} from './cases-voice.mjs';
import { sleep } from './util.mjs';

const PRODUCT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

/** Visible strings, Simplified Chinese interface (apps/mobile/src/ui/curated-localizations.json and screens). */
const TEXT = {
  TAB_HOME: '首页',
  TAB_HISTORY: '历史记录',
  TAB_ACCOUNT: '账户',
  SETTINGS: '设置',
  KEYBOARDS: 'Pressay 键盘',
  KEYBOARDS_EDIT: '编辑',
  KEYBOARDS_DONE: '完成',
  KEYBOARDS_ADD: '添加新键盘',
  REMOVE: '移除',
  VOICE_ROW: '语音',
  // HistoryScreen.tsx
  MODE_ALL: '全部',
  MODE_DICTATION: '口述',
  MODE_TRANSLATION: '翻译',
  MODE_COMMAND: '指令',
  COPY: '复制',
  COPY_RESULT: '复制结果',
  MORE: '更多',
  DELETE_RECORD: '删除记录',
  DELETE_TITLE: '删除这条记录？',
  DELETE_CONFIRM: '删除',
  CANCEL: '取消',
  // App.tsx, AboutScreen.tsx (mobile.update.*)
  UPDATE_RECOMMENDED: '有新版本可更新',
  UPDATE_LATER: '稍后提醒',
  UPDATE_CHECK: '检查更新',
  UPDATE_LATEST: '已是最新版本',
  UPDATE_REQUIRED: '需要更新',
  UPDATE_ACTION: '前往更新',
  // The keyboard's notice chip (curated-localizations.json) and the error copy (api-error.ts).
  UPDATE_BLOCKED: ['请更新 Pressay', '当前版本已停止支持'],
  ABOUT: '关于',
};

/** Typing keyboards a case adds when it needs them: the add-sheet row and the switch-bar glyph. */
const KEYBOARD_CHOICES = {
  pinyin: { layout: '拼音', name: '简体中文', glyph: '拼' },
  english: { layout: 'QWERTY', name: 'English (US)', glyph: 'EN' },
};
const REMOVE_TITLE = '移除这个键盘？';

/**
 * Marks `names` as not judged when the host declares one of the capabilities missing
 * (`host.limits`) or does not implement it at all.
 */
function unavailable(t, names, ...capabilities) {
  if (limited(t, names, ...capabilities)) return true;
  const absent = capabilities.filter((name) => {
    if (!name.includes('.')) return !t.host[name];
    const value = name.split('.').reduce((object, key) => object?.[key], t.host);
    return value === undefined;
  });
  if (absent.length === 0) return false;
  for (const name of names) t.skip(name, `本平台宿主尚未实现 ${absent.join('、')}`);
  return true;
}

const SEARCH_PHRASE = '附近评分最高的咖啡馆';

/** Rows of the history list on screen ("HH:MM, text"), newest first, without the time. */
/**
 * Rows of the history list as shown (filter kept), each as `time|text`: equal texts said in
 * different rows stay apart. Hosts without `app.historyRows` fall back to the visible labels.
 */
async function historyRows(host, limit = 40) {
  if (typeof host.app.historyRows === 'function') {
    return (await host.app.historyRows(limit)).map((row) => `${row.time}|${row.text}`);
  }
  const rows = (await host.app.labels())
    .filter((label) => /^\d{1,2}:\d{2}, /u.test(label))
    .map((label) => label.replace(/^(\d{1,2}:\d{2}), /u, '$1|'));
  return [...new Set(rows)];
}
/** The text of a `time|text` history row. */
const rowText = (row) => row.slice(row.indexOf('|') + 1);

async function openHistory(host) {
  await tabPages(host);
  await host.app.tab(TEXT.TAB_HISTORY);
  await sleep(1200);
}

/** Opens Account > Settings > Pressay keyboards. */
async function openKeyboards(host) {
  await tabPages(host);
  await host.app.tab(TEXT.TAB_ACCOUNT);
  must(await host.app.tap(TEXT.SETTINGS), 'settings row');
  await sleep(1000);
  must(await host.app.tap(TEXT.KEYBOARDS), 'keyboards row');
  await sleep(1200);
}

/** Names of the keyboards listed on the keyboards page, in order (the voice keyboard included). */
async function keyboardList(host) {
  const labels = await host.app.labels();
  const known = [TEXT.VOICE_ROW, ...Object.values(KEYBOARD_CHOICES).map((item) => item.name)];
  const listed = [];
  for (const label of labels) {
    if (label === TEXT.KEYBOARDS_ADD) break;
    const name = known.find((item) => label === item);
    if (name && !listed.includes(name)) listed.push(name);
  }
  return listed;
}

/** Adds a keyboard from the add sheet; returns whether its row was offered there. */
async function addKeyboard(host, choice) {
  must(await host.app.tap(TEXT.KEYBOARDS_ADD), 'add keyboard');
  await sleep(1200);
  // Sheet rows read "English (US) QWERTY" on Android and "English (US), QWERTY, EN" on
  // HarmonyOS, where the page under the sheet also lists "English (US), QWERTY".
  const offered = (await host.app.labels()).find(
    (label) =>
      label.startsWith(choice.name) &&
      label.includes(choice.layout) &&
      (!label.includes(', ') || label.endsWith(`, ${choice.glyph}`)),
  );
  if (offered) must(await host.app.tap(offered), `pick ${offered}`);
  else if (await host.app.has('Close')) await host.app.tap('Close');
  else await host.app.back();
  await sleep(1200);
  return Boolean(offered);
}

/** Removes a keyboard by its row's remove button; the page must be in edit mode. */
async function removeKeyboard(host, name) {
  const removed = await host.app.tapInRow(name, TEXT.REMOVE);
  if (!removed.ok) return removed;
  await sleep(800);
  const asked = await host.app.has(REMOVE_TITLE);
  if (asked) {
    must(await host.app.tap(TEXT.REMOVE), 'confirm removal');
    await sleep(800);
  }
  return { ...removed, asked };
}

/** Makes the keyboard list exactly `wanted` (names, voice keyboard included), in that order. */
export async function setKeyboards(host, wanted) {
  await openKeyboards(host);
  let list = await keyboardList(host);
  for (const name of wanted) {
    if (list.includes(name)) continue;
    const choice = Object.values(KEYBOARD_CHOICES).find((item) => item.name === name);
    if (!choice) throw new Error(`no add-sheet row known for ${name}`);
    await addKeyboard(host, choice);
    list = await keyboardList(host);
  }
  const extra = list.filter((name) => !wanted.includes(name));
  if (extra.length > 0) {
    must(await host.app.tap(TEXT.KEYBOARDS_EDIT), 'edit keyboards');
    await sleep(800);
    for (const name of extra) {
      must(await removeKeyboard(host, name), `remove ${name}`);
      await sleep(800);
    }
    must(await host.app.tap(TEXT.KEYBOARDS_DONE), 'finish editing');
    await sleep(800);
  }
  list = await keyboardList(host);
  if (list.join('|') !== wanted.join('|')) {
    // Order: drag each keyboard into place from the top.
    must(await host.app.tap(TEXT.KEYBOARDS_EDIT), 'edit keyboards');
    await sleep(800);
    for (const [index, name] of wanted.entries()) {
      list = await keyboardList(host);
      if (list[index] !== name) must(await host.app.drag(name, list[index]), `move ${name}`);
      await sleep(800);
    }
    must(await host.app.tap(TEXT.KEYBOARDS_DONE), 'finish editing');
    await sleep(800);
  }
  return keyboardList(host);
}

/** Which keyboard face is up: 'voice', or the glyph of the selected typing keyboard. */
async function face(host) {
  const labels = await host.keyboard.labels();
  if (labels.some((label) => label.includes(host.labels.START))) return 'voice';
  if (host.keyboard.selected) return host.keyboard.selected();
  return null;
}

/** Version strings of the contract (packages/contracts/src/common/client-policy.ts). */
function downloadUrls() {
  const source = readFileSync(
    path.join(PRODUCT_ROOT, 'packages/contracts/src/common/client-policy.ts'),
    'utf8',
  );
  const urls = {};
  for (const match of source.matchAll(/'(pressay-[a-z-]+)':\s*'(https:[^']+)'/gu)) {
    urls[match[1]] = match[2];
  }
  return urls;
}

/** PCM samples of a 16 kHz mono WAV made by the corpus. */
const pcmOf = (file) => readFileSync(file).subarray(44);

/** One WAV of the parts in order, written next to the first part. */
function joinSpeech(parts, name) {
  const pcm = Buffer.concat(parts.map((part) => pcmOf(part.file)));
  const header = Buffer.from(readFileSync(parts[0].file).subarray(0, 44));
  header.writeUInt32LE(36 + pcm.length, 4);
  header.writeUInt32LE(pcm.length, 40);
  const file = path.join(path.dirname(parts[0].file), `${name}.wav`);
  writeFileSync(file, Buffer.concat([header, pcm]));
  return { file, seconds: pcm.length / 32_000 };
}

/**
 * Makes the keyboard list include pinyin and English for a typing case; returns a restore
 * function that puts the original list back.
 */
export async function withTypingKeyboards(host) {
  await openKeyboards(host);
  const original = await keyboardList(host);
  const wanted = [
    ...original,
    ...[KEYBOARD_CHOICES.pinyin.name, KEYBOARD_CHOICES.english.name].filter(
      (name) => !original.includes(name),
    ),
  ];
  if (wanted.length !== original.length) await setKeyboards(host, wanted);
  await tabPages(host);
  return async () => {
    if (wanted.length !== original.length) await setKeyboards(host, original);
    await tabPages(host);
  };
}

export const CASES = [
  {
    id: 'D3',
    title: 'Delivery into chat and search boxes',
    async run(t) {
      const { host } = t;
      const names = {
        chat: '微信聊天框：结果仅写入一次，不发送消息',
        search: '浏览器搜索框：结果仅写入一次，不提交搜索',
        paragraph: '聊天框两段内容：换段生效且不触发发送',
      };
      t.skip(names.chat, CHAT_HOST);
      t.skip(names.paragraph, CHAT_HOST);
      if (unavailable(t, [names.search], 'other.open', 'other.text')) return;
      await host.other.open();
      const run = await speak(t, {
        say: SEARCH_PHRASE,
        read: () => host.other.text(),
        wait: 30,
      });
      await t.shot('search-box');
      const added = run.change.added;
      // Not submitted: the box keeps the text and the browser stays on the empty page with its
      // keyboard (a submitted search replaces the box with the results page's address).
      const kept = run.changedMs !== null && (await stays(() => host.other.text(), run.after, 5));
      const once =
        compact(run.after).length > 0 && compact(run.after).length <= 2 * compact(added).length;
      t.check(
        names.search,
        run.recording && kept && once && compact(added).length >= 4,
        `搜索框：${brief(run.after)}`,
      );
    },
  },
  {
    id: 'D5',
    title: 'Recording continues across the lock screen',
    async run(t) {
      const { host } = t;
      const name = '锁屏前、锁屏期间、解锁后各说一句：录音不中断，内容完整无重复，历史只新增一条';
      if (unavailable(t, [name], 'device.lock', 'device.unlock')) return;
      const parts = ['锁屏之前说的第一句话', '锁屏期间说的第二句话', '解锁以后说的第三句话'];
      const rendered = parts.map((text) => host.speech.render(text));
      const gap = host.speech.silence(4);
      const audio = joinSpeech([rendered[0], gap, rendered[1], gap, rendered[2]], 'd5-lock');
      const before = await host.app.history(3);
      await host.target.open();
      const lockAt = rendered[0].seconds + 1;
      const unlockAt = lockAt + gap.seconds + rendered[1].seconds + 1.5;
      const run = await speak(t, {
        file: audio,
        tail: 1.5,
        midway: {
          after: lockAt,
          run: async () => {
            await host.device.lock();
            await sleep((unlockAt - lockAt) * 1000);
            await host.device.unlock();
            await host.target.focus();
          },
        },
        wait: 40,
      });
      await t.shot('after-unlock');
      const text = compact(run.after);
      const complete = parts.every((part) => text.includes(compact(part).slice(0, 4)));
      const duplicated = parts.some((part) => text.split(compact(part).slice(0, 4)).length - 1 > 1);
      const after = await host.app.history(3);
      t.check(
        name,
        run.recording && complete && !duplicated && after[1] === before[0],
        `写入：${brief(run.after)}`,
      );
    },
  },
  {
    id: 'D9',
    title: 'Microphone taken over by another application',
    async run(t) {
      const { host } = t;
      const names = {
        alive: '双方不崩溃',
        ended: 'Pressay 结束录音并释放麦克风',
        kept: '已说内容写入原目标或保存在历史并可手动交付',
        late: '返回后不迟到补写',
      };
      if (unavailable(t, Object.values(names), 'device.occupyMicrophone')) return;
      const say = '这是被其他应用抢占麦克风之前说的话';
      const historyBefore = await host.app.history(3);
      await host.target.open();
      host.speech.load(host.speech.render(say).file);
      must(await host.keyboard.tap(host.labels.START), 'start');
      await sleep((host.speech.render(say).seconds + 1) * 1000);
      const occupied = await host.device.occupyMicrophone();
      await sleep(3000);
      await t.shot('other-recorder');
      const released = await host.device.releaseMicrophone();
      await host.target.focus();
      await sleep(1500);
      const draft = await host.target.text();
      const stillRecording = await host.keyboard.has(host.labels.STOP);
      await t.shot('back-in-target');
      const late = await stays(() => host.target.text(), draft, 10);
      const historyAfter = await host.app.history(3);
      const newest = historyAfter[0] ?? '';
      t.check(
        names.alive,
        occupied.ok && released.ok && (await host.app.foreground().catch(() => false)) !== null,
        `${occupied.error ?? ''}${released.error ?? ''}`,
      );
      t.check(names.ended, !stillRecording, `返回后键盘仍在录音：${stillRecording}`);
      t.skip('麦克风释放的系统指示', '文件语料下采音由文件替换，麦克风指示由真实麦克风冒烟判定');
      const inDraft = compact(draft).includes(compact(say).slice(0, 6));
      const inHistory =
        historyAfter[1] === historyBefore[0] && compact(newest).includes(compact(say).slice(0, 6));
      t.check(names.kept, inDraft || inHistory, `草稿：${brief(draft)}；历史：${brief(newest)}`);
      t.check(names.late, late, `10 秒内草稿${late ? '未变' : '被改写'}`);
    },
  },
  {
    id: 'H2',
    title: 'History copy, filters and single deletion',
    async run(t) {
      const { host } = t;
      const names = {
        copy: '复制口述、翻译与指令结果并粘贴，与记录逐字一致',
        filter: '全部、口述、翻译与指令筛选分类无串项',
        cancel: '删除时取消不改变数据',
        confirm: '确认只删除目标记录，其余条目保留',
      };
      if (
        unavailable(
          t,
          Object.values(names),
          'app.rowAction',
          'device.clipboard',
          'keyboard.hold',
          'app.tab',
        )
      ) {
        return;
      }
      // A number said aloud makes this run's dictation row unlike earlier runs' rows.
      const stamp = String(10 + Math.floor(Math.random() * 89));
      const records = {};
      /**
       * One voice run into a new draft. A keyboard that ignores the start (the known unresponsive
       * keyboard after the main app left the screen) recovers once the main app is opened, as a
       * person would, so a run that wrote nothing is said once more after that.
       */
      const record = async (kind, options) => {
        for (let attempt = 0; attempt < 2 && !records[kind]; attempt += 1) {
          if (attempt > 0) {
            t.note(`${kind} 未写入后重试`, '打开主 App 后再说一次');
            await host.app.open();
            await sleep(1500);
          }
          await host.target.open();
          records[kind] = (await speak(t, options)).change.added;
        }
      };
      await record('dictation', { say: `口述记录${stamp}号，今天整理会议纪要` });
      await withTargets(t, [ENGLISH], () =>
        record('translation', {
          say: '我们明天上午十点开会',
          start: holdTo(host, host.labels.START, ENGLISH.block),
          wait: 45,
        }),
      );
      // Command, where the platform's command capture takes the corpus.
      if (!lack(host, 'command')) {
        await record('command', { mode: 'command', say: '写一句提醒大家带电脑的话', wait: 45 });
      }
      t.note('本次三类结果', records);

      // Copy each record from its row and paste it back.
      const copied = {};
      for (const [kind, text] of Object.entries(records)) {
        if (!text) continue;
        // Reading the clipboard may bring another app forward (Harmony pastes into a note), so
        // it is read before the history is opened.
        const prior = await host.device.clipboard();
        await openHistory(host);
        // The row shows the record on one line: match on the first line's opening words.
        const row = text
          .trim()
          .split(/\s*\n\s*/u)[0]
          .slice(0, 12);
        // A run said a moment ago reaches the list once the app has reread its history.
        const listed = await until(async () => {
          if ((await host.app.labels()).some((label) => label.includes(row))) return true;
          await openHistory(host);
          return false;
        }, 20);
        if (!listed) {
          await t.shot(`no-row-${kind}`);
          t.note(`${kind} 行未出现时的标签`, (await host.app.labels()).slice(0, 40));
        }
        const action = kind === 'command' ? TEXT.COPY_RESULT : TEXT.COPY;
        const tapped = await host.app.rowAction(row, action);
        // The copy lands on the clipboard a moment after the tap; read until it changes.
        if (tapped.ok) await until(async () => (await host.device.clipboard()) !== prior, 5);
        copied[kind] = tapped.ok ? await host.device.clipboard() : `(${tapped.error})`;
      }
      const copyDetail = Object.entries(copied)
        .map(([kind, text]) => `${kind}：${brief(text)}`)
        .join('；');
      t.check(
        names.copy,
        Object.keys(records).length >= 2 &&
          Object.entries(records).every(
            ([kind, text]) => text && compact(copied[kind] ?? '') === compact(text),
          ),
        copyDetail,
      );
      if (lack(host, 'command')) t.note('指令', lack(host, 'command'));

      // Filters.
      await openHistory(host);
      const shown = {};
      for (const mode of [
        TEXT.MODE_DICTATION,
        TEXT.MODE_TRANSLATION,
        TEXT.MODE_COMMAND,
        TEXT.MODE_ALL,
      ]) {
        must(await host.app.tap(mode), `filter ${mode}`);
        await sleep(1200);
        shown[mode] = await historyRows(host);
      }
      await t.shot('filters');
      const has = (mode, text) =>
        shown[mode].some((row) => compact(rowText(row)) === compact(text));
      const filterOk =
        has(TEXT.MODE_DICTATION, records.dictation) &&
        !has(TEXT.MODE_TRANSLATION, records.dictation) &&
        !has(TEXT.MODE_COMMAND, records.dictation) &&
        has(TEXT.MODE_TRANSLATION, records.translation) &&
        !has(TEXT.MODE_DICTATION, records.translation) &&
        (!records.command ||
          (has(TEXT.MODE_COMMAND, records.command) &&
            !has(TEXT.MODE_DICTATION, records.command))) &&
        Object.values(records)
          .filter(Boolean)
          .every((text) => has(TEXT.MODE_ALL, text));
      t.check(
        names.filter,
        filterOk,
        Object.entries(shown)
          .map(([mode, rows]) => `${mode} ${rows.length} 条`)
          .join('、'),
      );

      // Delete the dictation record: cancel first, then confirm. The newest rows are compared,
      // by time and text: they hold this run's records and every row the deletion must keep.
      const WINDOW = 12;
      /**
       * Answers the deletion dialog. A tap the app ignores (the dialog is still up after it) is
       * tapped again and reported, since the criterion then rests on a second tap.
       */
      const answer = async (label) => {
        must(await host.app.tap(label), `deletion dialog: ${label}`);
        if (await until(async () => !(await host.app.has(TEXT.DELETE_TITLE)), 5)) return false;
        must(await host.app.tap(label), `deletion dialog: ${label} again`);
        await until(async () => !(await host.app.has(TEXT.DELETE_TITLE)), 5);
        return true;
      };
      const swallowed = '对话框按钮第一次点按无响应，补点后才生效；补点落在被测行为上，按约定不判';
      try {
        const before = await historyRows(host, WINDOW);
        const target = records.dictation
          .trim()
          .split(/\s*\n\s*/u)[0]
          .slice(0, 12);
        must(await host.app.rowAction(target, TEXT.MORE), 'more on the row');
        must(await host.app.tap(TEXT.DELETE_RECORD), 'delete record');
        const asked = await until(() => host.app.has(TEXT.DELETE_TITLE), 6);
        const cancelRetapped = asked ? await answer(TEXT.CANCEL) : false;
        await sleep(800);
        await openHistory(host);
        const afterCancel = await historyRows(host, WINDOW);
        if (cancelRetapped) t.skip(names.cancel, swallowed);
        else
          t.check(
            names.cancel,
            Boolean(asked) && JSON.stringify(afterCancel) === JSON.stringify(before),
            `前 ${WINDOW} 行${JSON.stringify(afterCancel) === JSON.stringify(before) ? '不变' : '有变化'}`,
          );
        must(await host.app.rowAction(target, TEXT.MORE), 'more on the row');
        must(await host.app.tap(TEXT.DELETE_RECORD), 'delete record');
        await until(() => host.app.has(TEXT.DELETE_TITLE), 6);
        const confirmRetapped = await answer(TEXT.DELETE_CONFIRM);
        await sleep(1200);
        await openHistory(host);
        const afterDelete = await historyRows(host, WINDOW);
        t.evidence('history-rows.json', { before, afterCancel, afterDelete });
        // Exactly this run's dictation row goes and every other row stays, in order; one row from
        // below the window moves up into it.
        const targetIndex = before.findIndex(
          (row) => compact(rowText(row)) === compact(records.dictation),
        );
        const expected = before.filter((_, index) => index !== targetIndex);
        const kept =
          JSON.stringify(afterDelete.slice(0, expected.length)) === JSON.stringify(expected);
        if (confirmRetapped) t.skip(names.confirm, swallowed);
        else
          t.check(
            names.confirm,
            targetIndex >= 0 &&
              !afterDelete.some((row) => compact(rowText(row)) === compact(records.dictation)) &&
              kept,
            `删除前目标在前 ${WINDOW} 行的第 ${targetIndex + 1} 行，删除后其余行${kept ? '与预期一致' : '与预期不一致'}`,
          );
      } finally {
        // Never leave the dialog up for the cases after this one.
        if (await host.app.has(TEXT.DELETE_TITLE)) await host.app.tap(TEXT.CANCEL);
      }
      await host.app.tab(TEXT.TAB_HOME);
    },
  },
  {
    id: 'K2',
    title: 'Keyboard configuration and switching order',
    async run(t) {
      const { host } = t;
      const names = {
        order: '增删并重排后返回外部应用，切换条顺序即时一致',
        added: '新增键盘可用',
        noDuplicate: '已启用的键盘不能重复添加',
        lastStays: '最后一项不能删除',
        adjacent: '在键盘上左右滑动按相邻顺序切换',
        ends: '两端不回绕',
      };
      if (
        unavailable(
          t,
          Object.values(names),
          'app.tapInRow',
          'app.drag',
          'keyboard.swipe',
          'app.tab',
        )
      ) {
        return;
      }
      await openKeyboards(host);
      const original = await keyboardList(host);
      t.note('原键盘列表', original);
      try {
        // Configure: voice, pinyin, English, then reorder English before pinyin.
        await setKeyboards(host, [
          TEXT.VOICE_ROW,
          KEYBOARD_CHOICES.pinyin.name,
          KEYBOARD_CHOICES.english.name,
        ]);
        const offered = await addKeyboard(host, KEYBOARD_CHOICES.pinyin);
        const listAfterRetry = await keyboardList(host);
        t.check(
          names.noDuplicate,
          !offered &&
            listAfterRetry.filter((name) => name === KEYBOARD_CHOICES.pinyin.name).length === 1,
          `添加列表${offered ? '仍' : '不再'}提供已启用的拼音；列表：${listAfterRetry.join('、')}`,
        );
        const wanted = [
          TEXT.VOICE_ROW,
          KEYBOARD_CHOICES.english.name,
          KEYBOARD_CHOICES.pinyin.name,
        ];
        const reordered = await setKeyboards(host, wanted);
        await host.target.open();
        const bar = (await host.keyboard.labels()).filter((label) => ['拼', 'EN'].includes(label));
        await t.shot('switch-bar');
        t.check(
          names.order,
          reordered.join('|') === wanted.join('|') && bar.join('|') === 'EN|拼',
          `设置页：${reordered.join('、')}；切换条：${bar.join('、')}`,
        );
        const english = await host.keyboard.tap('EN');
        await sleep(1200);
        await host.keyboard.keys(['o', 'k']);
        await sleep(1000);
        const typed = await host.target.text();
        await t.shot('typed-english');
        t.check(names.added, english.ok && /ok/iu.test(typed), `英文键盘输入：${brief(typed)}`);

        // Swipe order: voice → EN → 拼 (the bar's order), no wrap at either end. Which finger
        // direction moves forward is learned from the first try.
        const order = ['voice', 'EN', '拼'];
        const walk = async (forward, backward) => {
          await host.keyboard.surface('voice');
          await sleep(600);
          const seen = [await face(host)];
          for (const direction of [backward, forward, forward, forward, backward]) {
            must(await host.keyboard.swipe(direction), `swipe ${direction}`);
            await sleep(1000);
            seen.push(await face(host));
          }
          return seen;
        };
        let seen = await walk('left', 'right');
        if (seen[2] === 'voice' && seen[1] === 'EN') seen = await walk('right', 'left');
        await t.shot('after-swipes');
        t.note('滑动经过的键盘（初始、后退、前进×3、后退）', seen);
        if (seen.some((item) => item === null || !order.includes(item))) {
          t.skip(names.adjacent, `宿主读不出当前键盘：${seen.join(' → ')}`);
          t.skip(names.ends, `宿主读不出当前键盘：${seen.join(' → ')}`);
        } else {
          const at = seen.map((item) => order.indexOf(item));
          const steps = at.slice(1).map((value, index) => value - at[index]);
          t.check(
            names.adjacent,
            steps.every((step) => Math.abs(step) <= 1) && at.join(',') === '0,0,1,2,2,1',
            seen.join(' → '),
          );
          t.check(names.ends, at[1] === 0 && at[4] === 2, seen.join(' → '));
        }

        // The last keyboard cannot be removed.
        await setKeyboards(host, [TEXT.VOICE_ROW]);
        // With a single keyboard the page may offer no edit entry at all; that also keeps it.
        const editing = (await host.app.tap(TEXT.KEYBOARDS_EDIT)).ok;
        await sleep(800);
        const lastRemove = editing ? await removeKeyboard(host, TEXT.VOICE_ROW) : { ok: false };
        await sleep(800);
        const remaining = await keyboardList(host);
        await t.shot('last-keyboard');
        if (editing) must(await host.app.tap(TEXT.KEYBOARDS_DONE), 'finish editing');
        t.check(
          names.lastStays,
          remaining.length === 1 && remaining[0] === TEXT.VOICE_ROW,
          `${editing ? `移除键${lastRemove.ok ? '可点' : '不可用'}` : '只剩一个键盘时不提供编辑入口'}；列表：${remaining.join('、')}`,
        );
      } finally {
        await setKeyboards(host, original).catch((error) =>
          t.note('键盘列表未还原', `${error.message}；原值：${original.join('、')}`),
        );
        await tabPages(host);
      }
    },
  },
  {
    id: 'I8',
    title: 'Mobile version admission and update entry',
    async run(t) {
      const { host } = t;
      const names = {
        recommended: '建议升级状态显示提醒，更新入口指向本渠道下载地址',
        required: '停止支持状态阻断业务，更新入口指向本渠道下载地址',
        otherChannels: '其余渠道（iOS、Google Play、官网 APK 中未安装的）进入各自入口',
        laterThenCheck: '关闭建议升级提醒后继续使用，立即手动检查仍可执行',
        interval: '自动检查遵循现有间隔',
        offlineBlocked: '已知停止支持时策略查询失败，业务持续受限、更新入口可用',
        restored: '策略确认受支持后恢复业务',
        dataKept: '升级数据保全',
      };
      if (unavailable(t, Object.values(names), 'policy.write', 'device.openedUrl', 'app.kill')) {
        return;
      }
      t.skip(names.interval, '自动检查间隔以小时计，一轮验收内等不到下一次自动检查');
      t.skip(names.dataKept, '沿用 I2、I4 的匹配证据');
      const urls = downloadUrls();
      const kinds = host.clientKinds ?? [];
      // Address bars drop the scheme and the trailing slash; compare without them.
      const bare = (url) => (url ?? '').replace(/^https?:\/\/(www\.)?/u, '').replace(/\/$/u, '');
      const own = kinds.map((kind) => bare(urls[kind])).filter(Boolean);
      t.skip(
        names.otherChannels,
        `测试机只装了 ${kinds.join('、')} 的包，其余渠道的入口只能在对应安装包上判`,
      );
      const original = await host.policy.read(kinds);
      const restart = async () => {
        await host.app.kill();
        await host.app.open();
        await sleep(4000);
      };
      try {
        // Recommended update.
        for (const kind of kinds) {
          await host.policy.write(kind, { minimumVersion: '0.0.0', recommendedVersion: '99.0.0' });
        }
        await restart();
        const prompted = await until(() => host.app.has(TEXT.UPDATE_RECOMMENDED), 15);
        await t.shot('recommended');
        let opened = null;
        if (prompted) {
          must(await host.app.tap(TEXT.UPDATE_ACTION), 'update action');
          await sleep(2500);
          opened = await host.device.openedUrl();
          await host.app.open();
          await sleep(1500);
        }
        t.check(
          names.recommended,
          Boolean(prompted) && own.includes(bare(opened)),
          `提醒：${prompted ? '有' : '无'}；打开：${opened ?? '无'}；应为 ${own.join(' 或 ')}`,
        );

        // Dismiss, keep using, then check manually.
        if (await host.app.has(TEXT.UPDATE_LATER))
          must(await host.app.tap(TEXT.UPDATE_LATER), 'later');
        await sleep(1000);
        await host.target.open().catch(async (error) => {
          await t.shot('target-open-failed');
          throw error;
        });
        const used = await speak(t, { say: '关闭升级提醒以后继续使用' });
        await tabPages(host);
        // AccountScreen.tsx: About is a row of the account tab.
        await host.app.tab(TEXT.TAB_ACCOUNT);
        await sleep(800);
        const about = await host.app.tap(TEXT.ABOUT);
        await sleep(1000);
        const check = about.ok ? await host.app.tap(TEXT.UPDATE_CHECK) : about;
        // A manual check with an update pending answers with the prompt, or (HarmonyOS) by
        // opening the download page straight away.
        let checkedOpened = null;
        const answered = check.ok
          ? (await until(
              async () =>
                (await host.app.has(TEXT.UPDATE_RECOMMENDED)) ||
                (await host.app.has(TEXT.UPDATE_ACTION)) ||
                !(await host.app.foreground()),
              10,
            )) &&
            ((await host.app.foreground()) ||
              own.includes(bare((checkedOpened = await host.device.openedUrl()))))
          : false;
        await t.shot('manual-check');
        t.check(
          names.laterThenCheck,
          used.changedMs !== null && Boolean(answered),
          `口述：${brief(used.change.added)}；手动检查：${check.ok ? (answered ? (checkedOpened ? `打开 ${checkedOpened}` : '提示有更新') : '无回应') : check.error}`,
        );

        // Required update.
        for (const kind of kinds) {
          await host.policy.write(kind, { minimumVersion: '99.0.0', recommendedVersion: '99.0.0' });
        }
        await restart();
        const blocked = await until(() => host.app.has(TEXT.UPDATE_REQUIRED), 15);
        await t.shot('required');
        let openedRequired = null;
        if (blocked) {
          must(await host.app.tap(TEXT.UPDATE_ACTION), 'update action');
          await sleep(2500);
          openedRequired = await host.device.openedUrl();
        }
        // The keyboard learns it is unsupported from the server's answer to a voice request
        // (api-error.ts client_unsupported): try one and expect the notice, not a delivery.
        await host.target.open().catch(() => {});
        const tried = await speak(t, { say: '停止支持以后尝试口述', wait: 15 }).catch((error) => ({
          error: error.message,
          changedMs: null,
        }));
        const notice = (await host.keyboard.labels()).some((label) =>
          TEXT.UPDATE_BLOCKED.some((text) => label.includes(text)),
        );
        const keyboardBlocked = notice && tried.changedMs === null;
        await t.shot('keyboard-blocked');
        t.check(
          names.required,
          Boolean(blocked) && own.includes(bare(openedRequired)) && keyboardBlocked,
          `需要更新页：${blocked ? '有' : '无'}；打开：${openedRequired ?? '无'}；键盘提示停止支持：${notice}；写入：${tried.changedMs === null ? '无' : brief(tried.after)}`,
        );

        // Known unsupported, prompt closed, policy query failing.
        await host.app.kill();
        const offline = await host.device.network('offline');
        await host.app.open();
        await sleep(4000);
        const stillBlocked = await host.app.has(TEXT.UPDATE_REQUIRED);
        const entry = await host.app.has(TEXT.UPDATE_ACTION);
        await t.shot('offline-blocked');
        await host.device.network('online');
        t.check(
          names.offlineBlocked,
          offline.ok && stillBlocked && entry,
          `断开策略查询后：需要更新页 ${stillBlocked ? '仍在' : '消失'}，更新入口 ${entry ? '可用' : '不可用'}`,
        );

        // Supported again.
        for (const kind of kinds) await host.policy.write(kind, original[kind]);
        await restart();
        await tabPages(host);
        await host.target.open();
        const back = await speak(t, { say: '策略恢复以后可以继续口述' });
        t.check(
          names.restored,
          !(await host.app.has(TEXT.UPDATE_REQUIRED)) && back.changedMs !== null,
          brief(back.change.added),
        );
      } finally {
        for (const kind of kinds) {
          await host.policy
            .write(kind, original[kind])
            .catch((error) => t.note('策略未还原', `${kind}：${error.message}`));
        }
        await host.device.network('online').catch(() => {});
        await host.app.kill().catch(() => {});
        await host.app.open().catch(() => {});
      }
    },
  },
];
