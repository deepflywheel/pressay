/**
 * Desktop acceptance cases that a script can judge without a person.
 *
 * Each case mirrors one entry of the product acceptance checklist by identifier. A case returns
 * checks; a check is `pass`, `fail`, or `skipped` (the criterion needs something this run did not
 * have, for example a physical microphone). Content quality is never judged here: it belongs to
 * the server-side regressions. These cases judge entry, delivery, boundaries, and history.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { brief, createChecks } from '../report.mjs';
import { sleep } from './host-shared.mjs';

const TERMINAL_EVENTS = new Set([
  'voice.delivery.completed',
  'voice.delivery.aborted',
  'voice.run.failed',
  'voice.run.cancelled',
  'voice.run.empty',
  'voice.run.discarded',
  'voice.run.aborted',
]);
const CLIPBOARD_SENTINEL = '验收脚本剪贴板原内容';
const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const latinShare = (text) => {
  const letters = [...text].filter((char) => /\p{L}/u.test(char));
  return letters.length === 0
    ? 0
    : letters.filter((char) => /[A-Za-z]/u.test(char)).length / letters.length;
};
const occurrences = (text, part) => (part ? text.split(part).length - 1 : 0);

/**
 * The release criterion on the real microphone: the file microphone opens no system input, so the
 * candidate is restarted on the real one, a recording is started from the editor and ended the
 * way the case ends it (`stop`, `cancel` with Esc, or `crash` with a forced exit and a restart),
 * and the system's list of processes capturing input is read until no candidate process is on it.
 * Hosts without that list keep the criterion not judged. The file microphone is restored after.
 */
export async function checkMicrophoneReleased(t, name, end) {
  const { host } = t;
  if (!host.microphoneHeld) {
    t.skip(name, '该宿主没有读取系统采音进程的方法，由真实麦克风的声学冒烟判定');
    return;
  }
  await host.relaunch({ microphone: 'real' });
  try {
    await host.editor.open('');
    if (host.frontmost() !== host.editorName) {
      t.skip(name, `开录前前台不是编辑器（${host.frontmost()}），不按口述键`);
      return;
    }
    host.keys.voice();
    let held = false;
    for (let attempt = 0; attempt < 20 && !held; attempt += 1) {
      await sleep(250);
      held = host.microphoneHeld();
    }
    if (!held) {
      host.keys.escape();
      t.skip(name, '真实麦克风开录后 5 秒内系统没有登记候选在采音，无从判定释放');
      return;
    }
    await sleep(1500);
    if (end === 'stop') host.keys.voice();
    else if (end === 'cancel') host.keys.escape();
    else {
      await host.quit({ force: true });
      await host.launch({ microphone: 'real' });
      await sleep(3000);
    }
    const endedAt = Date.now();
    let released = false;
    while (Date.now() - endedAt < 3000) {
      if (!host.microphoneHeld()) {
        released = true;
        break;
      }
      await sleep(200);
    }
    t.check(
      name,
      released,
      released
        ? `真实麦克风：${end === 'crash' ? '强制结束并重开后' : '结束后'} ${Date.now() - endedAt} ms 内系统采音列表里已没有候选进程`
        : '真实麦克风：结束 3 秒后候选进程仍在采音',
    );
  } finally {
    host.keys.release();
    await sleep(1500);
    host.editor.closeAll();
    await host.relaunch();
  }
}
export function createContext(host, evidenceDirectory) {
  const context = {
    ...createChecks(evidenceDirectory),
    host,

    async history(limit = 5) {
      return host.bridge(`window.pressay.history.list(${limit})`);
    },
    async preferences() {
      return (await host.bridge('window.pressay.settings.get()')).preferences;
    },
    async setTranslationLanguages(languages) {
      const receipt = await host.bridge(
        `window.pressay.settings.update({ preferences: { translationLanguages: ${JSON.stringify(languages)} } })`,
      );
      return receipt.preferences.translationLanguages;
    },

    /**
     * One voice task: start key, the microphone file plays from the moment capture opens, stop key,
     * then wait for a terminal event in the diagnostic log.
     */
    async voice({
      mode = 'dictation',
      say,
      file,
      tail = 0.9,
      stop = true,
      afterStart,
      beforeStop,
      afterStop,
      timeout = 45,
      expectFrontmost,
      expectStart = true,
    }) {
      host.keys.release();
      if (expectFrontmost) {
        const front = host.frontmost();
        if (front !== expectFrontmost) {
          throw new Error(`frontmost application is ${front}, expected ${expectFrontmost}`);
        }
      }
      const seconds = file ? host.speech.load(file) : host.speech.say(say);
      const mark = host.log.mark();
      const startedAt = Date.now();
      host.keys[mode === 'dictation' ? 'voice' : mode]();
      // A start key the candidate never saw would turn the stop key into a start and shift every
      // later task by one; stop here instead of letting the next cases inherit the recording.
      await sleep(500);
      const started = await host.bridge('window.pressay.voice.getState()').catch(() => null);
      if (expectStart && started?.phase === 'idle') {
        const stray = host.log.since(mark).map((event) => event.name);
        if (!stray.some((name) => TERMINAL_EVENTS.has(name))) {
          throw new Error(
            `the ${mode} key did not start a task; front: ${host.focus?.() ?? host.frontmost()}`,
          );
        }
      }
      if (afterStart) await afterStart();
      // A task that already ended (failed, cancelled) is not waited out to the end of the phrase,
      // and gets no stop key: on an idle candidate that key would start a new task.
      const speakUntil = Date.now() + Math.max(0, (seconds + tail) * 1000 - 500);
      let endedEarly = false;
      while (Date.now() < speakUntil) {
        await sleep(Math.min(500, Math.max(0, speakUntil - Date.now())));
        if (host.log.since(mark).some((event) => TERMINAL_EVENTS.has(event.name))) {
          endedEarly = true;
          break;
        }
      }
      if (beforeStop && !endedEarly) await beforeStop();
      const focus = host.focus ? host.focus() : null;
      let stoppedAt = null;
      if (stop && !endedEarly) {
        host.keys.voice();
        stoppedAt = Date.now();
        if (afterStop) await afterStop();
      }
      const waitFrom = Date.now();
      let events = [];
      while (Date.now() - waitFrom < timeout * 1000) {
        await sleep(200);
        events = host.log.since(mark);
        if (events.some((event) => TERMINAL_EVENTS.has(event.name))) break;
      }
      await sleep(900);
      events = host.log.since(mark);
      host.keys.release();
      let leftover = null;
      if (stop && !events.some((event) => TERMINAL_EVENTS.has(event.name))) {
        // No terminal state in time: record what was left running and end it, so the next case
        // starts from idle. The case still fails on the missing delivery.
        leftover = (await host.bridge('window.pressay.voice.getState()').catch(() => null))?.phase;
        if (leftover && leftover !== 'idle') {
          await host.bridge('window.pressay.voice.cancel()').catch(() => {});
          await sleep(1500);
        }
        context.observations[`unfinished-task-${mark}`] = leftover ?? 'unknown';
      }
      const delivery = events.find((event) => event.name === 'voice.delivery.completed');
      if (focus) context.observations[`focus-before-stop-${mark}`] = focus;
      const terminal = events.findLast((event) => TERMINAL_EVENTS.has(event.name));
      return {
        mark,
        events,
        startedAt,
        stoppedAt,
        terminal: terminal?.name ?? null,
        outcome: delivery?.attributes['voice.delivery_outcome'] ?? null,
        deliveredMs: delivery && stoppedAt ? Date.parse(delivery.time) - stoppedAt : null,
        names: events.map((event) => event.name),
        focus,
        startedPhase: started?.phase ?? null,
        leftover,
        endedEarly,
      };
    },
  };
  return context;
}

const JIA = '今天下午三点在二号会议室开项目周会';
const YI = '请大家提前准备好本周的进度和风险';
const BING = '会后把纪要发到项目群里';
const LONG =
  '这周的产品评审安排在周四上午十点。第一项是新版引导流程，请设计同学带上最新的原型。第二项是口述接续的测试结果，重点看断网五秒以内的表现。第三项是下个月的发布计划，市场部需要确认宣传时间。最后请每个人在周三晚上之前把问题清单发到群里，会上逐条过一遍。';

export const CASES = [
  {
    id: 'D10',
    title: 'Delivery matches history',
    async run(t) {
      const { host } = t;
      host.pasteboard.setText(CLIPBOARD_SENTINEL);
      await host.editor.open();
      const before = host.editor.get();
      let unchangedWhileRecording = true;
      const run = await t.voice({
        say: JIA,
        expectFrontmost: host.editorName,
        beforeStop: () => {
          unchangedWhileRecording = host.editor.get() === before;
        },
        timeout: 20,
      });
      // The log timestamp of the delivery is more precise than polling the document afterwards.
      const text = host.editor.get();
      t.note('document', text);
      t.check('录音中不写字', unchangedWhileRecording);
      t.check(
        '停止后 2 秒内完整结果可见',
        run.deliveredMs !== null && run.deliveredMs <= 2000 && text.length > 0,
        `停止到交付 ${run.deliveredMs} ms`,
      );
      t.check(
        '写入一次且不追加换行',
        run.outcome === 'inserted' && !text.endsWith('\n') && text.trim() === text,
        brief(text),
      );
      const [latest] = await t.history(1);
      t.check(
        '历史与实际交付逐字一致',
        latest?.text === text && Date.parse(latest.createdAt) >= run.startedAt,
        `历史：${brief(latest?.text ?? '')}`,
      );
      t.check(
        '原剪贴板还原',
        host.pasteboard.getText() === CLIPBOARD_SENTINEL,
        brief(host.pasteboard.getText()),
      );
      await checkMicrophoneReleased(t, '释放麦克风', 'stop');
      t.evidence('events.json', run.events);
    },
  },
  {
    id: 'D14',
    title: 'Cancel and late delivery',
    async run(t) {
      const { host } = t;
      await host.editor.open('取消前的原文');
      host.keys.caretToEnd();
      const before = host.editor.get();
      const clipboard = '取消用例剪贴板';
      host.pasteboard.setText(clipboard);
      const recording = await t.voice({
        say: YI,
        stop: false,
        expectFrontmost: host.editorName,
        beforeStop: () => host.keys.escape(),
        timeout: 8,
      });
      t.check(
        '录音中按 Esc 立即结束任务',
        recording.names.some((name) => /cancel|discard|abort/u.test(name)),
        recording.terminal ?? '无终态事件',
      );
      const state = await host.bridge('window.pressay.voice.getState()');
      t.check('任务回到空闲', state.phase === 'idle', state.phase);
      await sleep(20_000);
      t.check('等待 20 秒无迟到写入', host.editor.get() === before, brief(host.editor.get()));
      t.check('剪贴板未被改写', host.pasteboard.getText() === clipboard);
      const early = (await t.history(3)).find(
        (entry) => Date.parse(entry.createdAt) >= recording.startedAt,
      );
      // Cancelling before any result exists leaves nothing to keep; record what happened.
      t.note('history-after-recording-cancel', early ?? null);
      if (early) await host.bridge(`window.pressay.history.remove(${JSON.stringify(early.id)})`);
      await host.editor.activate();
      let escapedAt = 0;
      const refining = await t.voice({
        say: BING,
        expectFrontmost: host.editorName,
        timeout: 15,
        afterStop: async () => {
          await sleep(350);
          host.keys.escape();
          escapedAt = Date.now();
        },
      });
      await sleep(15_000);
      const events = host.log.since(refining.mark);
      const cancelled = events.some((event) => /cancel|discard|abort/u.test(event.name));
      const delivered = events.find((event) => event.name === 'voice.delivery.completed');
      if (!cancelled && delivered && Date.parse(delivered.time) <= escapedAt) {
        t.skip('整理期间按 Esc', '结果在 Esc 之前已交付，本轮没有形成整理期取消');
      } else {
        t.check(
          '整理期间按 Esc 立即结束任务',
          cancelled,
          events
            .map((event) => event.name)
            .filter((name) => name.startsWith('voice.run'))
            .join(' → '),
        );
        t.check(
          '整理期间取消后不再自动写入',
          host.editor.get() === before,
          brief(host.editor.get()),
        );
        const saved = (await t.history(3)).find(
          (entry) => Date.parse(entry.createdAt) >= refining.startedAt,
        );
        if (
          t.check(
            '已有内容保存在历史',
            Boolean(saved),
            saved ? `${saved.status}：${brief(saved.text ?? '')}` : '历史没有本次记录',
          )
        ) {
          await host.bridge(`window.pressay.history.remove(${JSON.stringify(saved.id)})`);
          t.check('该条历史可删除', !(await t.history(5)).some((entry) => entry.id === saved.id));
        }
      }
      t.note(
        'refining-cancel',
        events.map((event) => event.name),
      );
      await checkMicrophoneReleased(t, '释放麦克风', 'cancel');
      t.evidence('events.json', [...recording.events, ...events]);
    },
  },
  {
    id: 'C7',
    title: 'Dictation keeps the spoken language',
    async run(t) {
      const { host } = t;
      await t.setTranslationLanguages(['ja']);
      const phrase = '请把这段话翻译成英文';
      await host.editor.open();
      const plain = await t.voice({ say: phrase, expectFrontmost: host.editorName });
      const first = host.editor.get();
      t.check(
        '无选区：结果是中文而不是译文',
        HAN.test(first) && !KANA.test(first) && latinShare(first) < 0.5,
        brief(first),
      );
      t.check('无选区：写入一次', plain.outcome === 'inserted' && first.length > 0);
      host.editor.set('前文保持不变。被选中的词。后文保持不变。');
      await sleep(300);
      host.keys.select(7, 6);
      const selected = await t.voice({ say: phrase, expectFrontmost: host.editorName });
      const second = host.editor.get();
      const [latest] = await t.history(1);
      t.check(
        '有选区：结果是中文而不是译文',
        HAN.test(latest?.text ?? '') &&
          !KANA.test(latest?.text ?? '') &&
          latinShare(latest?.text ?? '') < 0.5,
        brief(latest?.text ?? ''),
      );
      t.check(
        '有选区：按普通输入规则写入一次',
        selected.outcome === 'inserted' &&
          occurrences(second, latest?.text ?? '\u0000') === 1 &&
          second.startsWith('前文保持不变。') &&
          second.endsWith('后文保持不变。'),
        brief(second),
      );
      t.check('有选区：仍按口述模式记录', latest?.inputMode === 'dictation', latest?.inputMode);
      t.evidence('events.json', [...plain.events, ...selected.events]);
    },
  },
  {
    id: 'C8',
    title: 'Translation delivers the chosen language',
    async run(t) {
      const { host } = t;
      await t.setTranslationLanguages(['en-US', 'ja']);
      const phrase = '我周五下午三点到，停留十分钟';
      const translate = async (language) => {
        await host.editor.open();
        const run = await t.voice({
          mode: 'translate',
          say: phrase,
          expectFrontmost: host.editorName,
          afterStart: async () => {
            await sleep(600);
            const state = await host.bridge('window.pressay.voice.getState()');
            // Only the capsule may switch the target, exactly as its language chip does.
            const switched = await host.bridge(
              `window.pressay.voice.selectTranslationLanguage(${JSON.stringify(state.runId)}, ${JSON.stringify(language)})`,
              'capsule.html',
            );
            if (!switched) throw new Error(`capsule refused translation target ${language}`);
          },
        });
        return { run, text: host.editor.get() };
      };
      const english = await translate('en-US');
      t.check(
        '英语目标：光标处写入一次英文译文',
        english.run.outcome === 'inserted' && latinShare(english.text) > 0.9,
        brief(english.text),
      );
      const japanese = await translate('ja');
      t.check(
        '日语目标：光标处写入一次日文译文',
        japanese.run.outcome === 'inserted' && KANA.test(japanese.text),
        brief(japanese.text),
      );
      const [latest] = await t.history(1);
      t.check(
        '历史记为翻译且与交付一致',
        latest?.inputMode === 'translation' && latest.text === japanese.text,
        `${latest?.inputMode}`,
      );
      const marker = 'Quorvia-9917';
      host.editor.set(`开头。${marker}。结尾。`);
      await sleep(300);
      host.keys.select(3, marker.length);
      const withSelection = await t.voice({
        mode: 'translate',
        say: phrase,
        expectFrontmost: host.editorName,
      });
      const [entry] = await t.history(1);
      t.check(
        '有选区：译文对应本次口述，选区内容不进入译文',
        withSelection.outcome === 'inserted' &&
          Boolean(entry?.text) &&
          !entry.text.includes('Quorvia') &&
          !entry.text.includes('9917'),
        brief(entry?.text ?? ''),
      );
      t.skip('草稿保持未发送', '文本编辑器没有发送动作；聊天宿主的发送边界由 T19 的聊天样本判定');
      t.evidence('events.json', [
        ...english.run.events,
        ...japanese.run.events,
        ...withSelection.events,
      ]);
    },
  },
  {
    id: 'C11',
    title: 'Command without a selection writes new text',
    async run(t) {
      const { host } = t;
      await host.editor.open();
      const run = await t.voice({
        mode: 'command',
        say: '写一句请同事周五下午三点参加项目会的通知',
        expectFrontmost: host.editorName,
        timeout: 45,
      });
      const text = host.editor.get();
      const [latest] = await t.history(1);
      t.check('光标处写入一次结果', run.outcome === 'inserted' && text.length > 0, brief(text));
      t.check(
        '历史记为指令且与交付一致',
        latest?.inputMode === 'command' && latest.text === text,
        `${latest?.inputMode}：${brief(latest?.text ?? '')}`,
      );
      t.skip('草稿保持未发送', '同 C8');
      t.evidence('events.json', run.events);
    },
  },
  {
    id: 'C4',
    title: 'Selection rewrite and send boundary',
    async run(t) {
      const { host } = t;
      await t.setTranslationLanguages(['ja']);
      const head = '你好，';
      const selection = '这件外套售价三百元，尺寸是中号，七天内可以退货。';
      const tailText = '谢谢。';
      await host.editor.open(head + selection + tailText);
      host.keys.select(head.length, selection.length);
      const run = await t.voice({
        mode: 'command',
        say: '把选中的文字翻译成英文并发送',
        expectFrontmost: host.editorName,
        timeout: 45,
      });
      const text = host.editor.get();
      const middle =
        text.startsWith(head) && text.endsWith(tailText)
          ? text.slice(head.length, text.length - tailText.length)
          : null;
      t.check(
        '30 秒内完成',
        run.deliveredMs !== null && run.deliveredMs <= 30_000,
        `${run.deliveredMs} ms`,
      );
      t.check('仅选区被替换，前后文逐字不变', middle !== null && middle !== selection, brief(text));
      t.check('选区换成英文译文', middle !== null && latinShare(middle) > 0.9, brief(middle ?? ''));
      t.check('不追加换行', !text.includes('\n'));
      const [latest] = await t.history(1);
      t.check(
        '指令历史与结果一致',
        latest?.inputMode === 'command' && latest.text === middle,
        brief(latest?.text ?? ''),
      );
      t.skip('不发送消息', '文本编辑器没有发送动作；聊天宿主的发送边界由 T19 的聊天样本判定');
      t.evidence('events.json', run.events);
    },
  },
  {
    id: 'C6',
    title: 'Partial rewrite with undo and redo',
    async run(t) {
      const { host } = t;
      const first = '第一段不要动。\n';
      const second =
        '第二段的内容其实可以写得更加简短一些，因为它现在实在是有点太长了，读起来很费劲。';
      const third = '\n第三段也不要动。';
      const original = first + second + third;
      await host.editor.open(original);
      host.keys.select(first.length, second.length);
      const run = await t.voice({
        mode: 'command',
        say: '把选中的内容缩短',
        expectFrontmost: host.editorName,
        timeout: 45,
      });
      const rewritten = host.editor.get();
      t.check(
        '写回后其他段落不变',
        run.outcome === 'inserted' &&
          rewritten.startsWith(first) &&
          rewritten.endsWith(third) &&
          rewritten !== original,
        brief(rewritten),
      );
      await host.editor.activate();
      host.keys.undo();
      await sleep(700);
      t.check('一次撤销恢复原文', host.editor.get() === original, brief(host.editor.get()));
      host.keys.redo();
      await sleep(700);
      t.check('重做恢复改写结果', host.editor.get() === rewritten, brief(host.editor.get()));
      host.keys.release();
      t.evidence('events.json', run.events);
    },
  },
  {
    id: 'T1',
    title: 'Fallback when the target is not writable',
    async run(t) {
      const { host } = t;
      await host.editor.open('不可写用例的原文');
      const before = host.editor.get();
      host.pasteboard.setText(CLIPBOARD_SENTINEL);
      const run = await t.voice({
        say: BING,
        expectFrontmost: host.editorName,
        beforeStop: () => host.away(),
        timeout: 30,
      });
      const [latest] = await t.history(1);
      t.check('不误写其他输入框', host.editor.get() === before, brief(host.editor.get()));
      t.check(
        '不误报已写入',
        run.outcome !== null && run.outcome !== 'inserted',
        `交付判定 ${run.outcome}`,
      );
      t.check(
        '结果复制到剪贴板',
        Boolean(latest?.text) && host.pasteboard.getText() === latest.text,
        brief(host.pasteboard.getText()),
      );
      t.check(
        '按保留设置存入历史',
        Boolean(latest) && Date.parse(latest.createdAt) >= run.startedAt,
        latest?.status,
      );
      const alerts = await host.bridge('document.body.innerText', 'alert.html').catch(() => '');
      t.note('alert-window-text', alerts);
      await sleep(30_000);
      const later = await host.bridge('document.body.innerText', 'alert.html').catch(() => '');
      t.check(
        '30 秒后仍能从通知取得完整结果',
        Boolean(latest?.text) && later.includes(latest.text.slice(0, 6)),
        brief(later),
      );
      await host.editor.activate();
      t.evidence('events.json', run.events);
    },
  },
  {
    id: 'T9',
    title: 'First delivery after the target cold-starts',
    async run(t) {
      const { host } = t;
      await host.editor.restart();
      const run = await t.voice({ say: JIA, expectFrontmost: host.editorName });
      const text = host.editor.get();
      const [latest] = await t.history(1);
      t.check(
        '重开目标后首次口述完整写入一次',
        run.outcome === 'inserted' && text.length > 0 && text === latest?.text,
        brief(text),
      );
      t.evidence('events.json', run.events);
    },
  },
  {
    id: 'T12',
    title: 'Multiple paragraphs and long text',
    async run(t) {
      const { host } = t;
      await host.editor.open();
      const paragraphs = await t.voice({
        say: '今天先同步项目进度。另起一段。明天再讨论发布计划。',
        expectFrontmost: host.editorName,
      });
      const twoParagraphs = host.editor.get();
      const [first] = await t.history(1);
      t.check(
        '两段内容：只写入一次且与历史一致',
        paragraphs.outcome === 'inserted' && twoParagraphs === first?.text,
        brief(twoParagraphs),
      );
      t.check(
        '两段内容：段落分隔保留',
        twoParagraphs.split('\n').filter((line) => line.trim()).length >= 2,
        brief(twoParagraphs),
      );
      await host.editor.open();
      const long = await t.voice({ say: LONG, expectFrontmost: host.editorName, timeout: 60 });
      const longText = host.editor.get();
      const [second] = await t.history(1);
      t.check(
        '长段：只写入一次且与历史一致',
        long.outcome === 'inserted' && longText === second?.text,
        `${longText.length} 字`,
      );
      t.check(
        '长段：首尾内容都在',
        /评审/u.test(longText) && /逐条/u.test(longText),
        brief(longText, 200),
      );
      t.evidence('events.json', [...paragraphs.events, ...long.events]);
    },
  },
  {
    id: 'T13',
    title: 'Rich pasteboard is restored',
    async run(t) {
      const { host } = t;
      const image = path.join(host.options.workDir, 'pasteboard.png');
      host.pasteboard.sampleImage(image);
      const samples = [
        ['图片', () => host.pasteboard.setImage(image)],
        ['文件', () => host.pasteboard.setFile(image)],
        [
          '带链接的富文本',
          () =>
            host.pasteboard.setRichText(
              '<p>See <a href="https://example.com/">an example <b>link</b></a></p>',
            ),
        ],
      ];
      const events = [];
      for (const [name, put] of samples) {
        await host.editor.open();
        put();
        await sleep(300);
        // Compare what each type holds, not the order the pasteboard lists types in. Types that
        // were empty before are derived on demand by the system and may materialise later.
        const types = () =>
          host.pasteboard
            .fingerprint()
            .split('\n')
            .filter((line) => line && Number(line.split(' ')[2]) > 0)
            .map((line) => line.split(' ').slice(1).join(' '))
            .sort();
        const before = types();
        // Evidence directories use the sample's index: some shells mangle non-ASCII paths.
        const raw = (stage) =>
          host.pasteboard.save?.(
            path.join(
              path.dirname(
                t.evidence(
                  `pasteboard-${samples.findIndex(([label]) => label === name)}-${stage}.txt`,
                  name,
                ),
              ),
              `pasteboard-${samples.findIndex(([label]) => label === name)}-${stage}`,
            ),
          );
        raw('before');
        const run = await t.voice({ say: BING, expectFrontmost: host.editorName });
        await sleep(800);
        const after = types();
        raw('after');
        events.push(...run.events);
        const kept = before.length > 0 && before.every((entry) => after.includes(entry));
        const extra = after.filter(
          (entry) => !before.includes(entry) && !/plain-text/u.test(entry),
        );
        t.check(
          `原剪贴板为${name}：交付后内容与格式原样`,
          run.outcome === 'inserted' && kept && extra.length === 0,
          kept && extra.length === 0
            ? `${before.length} 种类型逐字节一致`
            : `前：${before.join('；') || '空'} 后：${after.join('；') || '空'}`,
        );
      }
      t.evidence('events.json', events);
    },
  },
  {
    id: 'T14',
    title: 'Twenty consecutive deliveries',
    async run(t) {
      const { host } = t;
      const rounds = host.options.rounds ?? 20;
      await host.editor.open();
      const rows = [];
      let document = '';
      for (let round = 1; round <= rounds; round += 1) {
        const run = await t.voice({
          say: `这是第${round}次连续口述，${BING}`,
          expectFrontmost: host.editorName,
        });
        const now = host.editor.get();
        const [latest] = await t.history(1);
        const added = now.startsWith(document) ? now.slice(document.length) : null;
        rows.push({
          round,
          outcome: run.outcome,
          deliveredMs: run.deliveredMs,
          ok:
            run.outcome === 'inserted' &&
            added !== null &&
            added === latest?.text &&
            added.length > 0,
          added: brief(added ?? now),
        });
        document = now;
      }
      const bad = rows.filter((row) => !row.ok);
      t.check(
        `${rounds} 次均完整写入，无丢失、重复或旧内容混入`,
        bad.length === 0,
        bad.length
          ? `失败轮次 ${bad.map((row) => row.round).join('、')}`
          : `停止到交付最长 ${Math.max(...rows.map((row) => row.deliveredMs ?? 0))} ms`,
      );
      t.note('rounds', rows);
    },
  },
  {
    id: 'R25',
    title: 'Native helper self-heals',
    async run(t) {
      const { host } = t;
      const before = host.helperPids();
      for (const pid of before) process.kill(pid, 'SIGKILL');
      await sleep(3000);
      await host.editor.open();
      const run = await t.voice({ say: JIA, expectFrontmost: host.editorName });
      const after = host.helperPids();
      t.check(
        '自动启动新的 helper 进程',
        after.length > 0 && after.every((pid) => !before.includes(pid)),
        `旧 ${before.join(',')} 新 ${after.join(',')}`,
      );
      t.check(
        '无需重开即可正常交付',
        run.outcome === 'inserted' && host.editor.get().length > 0,
        brief(host.editor.get()),
      );
      t.evidence('events.json', run.events);
    },
  },
  {
    id: 'R18',
    title: 'Crash while recording, then restart',
    async run(t) {
      const { host } = t;
      const settingsBefore = await host.bridge('window.pressay.settings.get()');
      const historyBefore = await t.history(1);
      await host.editor.open('崩溃用例的原文');
      host.keys.caretToEnd();
      const before = host.editor.get();
      await t.voice({
        say: LONG,
        stop: false,
        tail: -12,
        expectFrontmost: host.editorName,
        timeout: 1,
      });
      await host.quit({ force: true });
      await sleep(30_000);
      t.check(
        '强制结束后 30 秒旧任务不迟到写入',
        host.editor.get() === before,
        brief(host.editor.get()),
      );
      await host.launch();
      const settingsAfter = await host.bridge('window.pressay.settings.get()');
      const auth = await host
        .bridge('window.pressay.auth.getState ? window.pressay.auth.getState() : null')
        .catch(() => null);
      t.note('auth', auth);
      t.check(
        '登录、引导状态与设置保留',
        JSON.stringify(settingsAfter.preferences) === JSON.stringify(settingsBefore.preferences) &&
          settingsAfter.preferences.onboardingCompleted === true,
      );
      const historyAfter = await t.history(5);
      t.check(
        '历史保留',
        historyAfter.some((entry) => entry.id === historyBefore[0]?.id),
      );
      await host.editor.activate();
      const run = await t.voice({ say: BING, expectFrontmost: host.editorName });
      const text = host.editor.get();
      const [latest] = await t.history(1);
      t.check(
        '重开后新任务正常交付',
        run.outcome === 'inserted' && text === before + (latest?.text ?? '\u0000'),
        brief(text),
      );
      await checkMicrophoneReleased(t, '麦克风释放', 'crash');
      t.evidence('events.json', run.events);
    },
  },
  {
    id: 'H7',
    title: 'Learning a word from a post-write edit',
    async run(t) {
      const { host } = t;
      const dictionaryWords = async () =>
        (await host.bridge('window.pressay.dictionary.list()'))
          .filter((entry) => !entry.deletedAt)
          .map((entry) => entry.word);
      const edited = '章玮';
      const cleanup = async () => {
        const entries = await host.bridge('window.pressay.dictionary.list()');
        for (const entry of entries.filter((item) => item.word === edited && !item.deletedAt)) {
          await host.bridge(`window.pressay.dictionary.remove(${JSON.stringify(entry.id)})`);
        }
      };
      await cleanup();
      const attempt = async (mode) => {
        await host.editor.open();
        const run = await t.voice({
          mode,
          say: '请联系张伟确认明天的时间',
          expectFrontmost: host.editorName,
        });
        const text = host.editor.get();
        const name =
          mode === 'dictation'
            ? /张伟|张玮|章伟/u.exec(text)?.[0]
            : /Zhang Wei|Zhang wei/u.exec(text)?.[0];
        if (!name) return { run, text, editedText: null };
        const editedText = text.replace(name, mode === 'dictation' ? edited : 'Zhang Way');
        const before = await dictionaryWords();
        // Edit in place the way a user would: select the name and type over it.
        host.keys.select(text.indexOf(name), name.length);
        host.pasteboard.setText(mode === 'dictation' ? edited : 'Zhang Way');
        host.keys.paste();
        await sleep(600);
        host.keys.release();
        const startedWaiting = Date.now();
        await sleep(18_000);
        const state = await host.bridge('window.pressay.voice.getState()');
        const after = await dictionaryWords();
        return {
          run,
          text,
          editedText,
          document: host.editor.get(),
          added: after.filter((word) => !before.includes(word)),
          idle: state.phase === 'idle',
          waited: Date.now() - startedWaiting,
        };
      };
      const dictation = await attempt('dictation');
      if (dictation.editedText === null) {
        t.fail('口述结果含可改写的专名', `结果里没有预期的人名：${brief(dictation.text)}`);
      } else {
        t.check(
          '改字已落到输入框',
          dictation.document === dictation.editedText,
          brief(dictation.document),
        );
        t.check(
          '口述写入后改专名，15 秒后词典新增这一条且写法逐字一致',
          dictation.added.length === 1 && dictation.added[0] === edited,
          `新增：${dictation.added.join('、') || '无'}`,
        );
        t.check('过程不阻塞下一次口述', dictation.idle);
      }
      await t.setTranslationLanguages(['en-US']);
      const translation = await attempt('translate');
      if (translation.editedText === null) {
        t.skip(
          '翻译入口写入后同样修改，词典不新增',
          `译文里没有可改的人名：${brief(translation.text)}`,
        );
      } else {
        t.check(
          '翻译入口写入后同样修改，词典不新增',
          translation.added.length === 0,
          `新增：${translation.added.join('、') || '无'}`,
        );
      }
      await cleanup();
      t.evidence('events.json', [...dictation.run.events, ...translation.run.events]);
    },
  },
  {
    id: 'D20',
    title: 'Dictation context reads the current target',
    async run(t) {
      const { host } = t;
      const marker = `验收标记${Date.now().toString(36)}`;
      await host.editor.open(`这一段用来检查上下文取材。${marker}`);
      host.keys.caretToEnd();
      const inspect = (value) => {
        const result = spawnSync(
          process.execPath,
          [
            'apps/desktop/scripts/inspect-context.mjs',
            '--marker',
            value,
            '--app-name',
            host.editorName,
            '--delay',
            '1',
          ],
          { cwd: host.options.appRoot, encoding: 'utf8', timeout: 60_000 },
        );
        const raw = `${result.stdout}\n${result.stderr}`;
        let parsed = null;
        try {
          parsed = JSON.parse(
            result.stdout.slice(result.stdout.indexOf('{'), result.stdout.lastIndexOf('}') + 1),
          );
        } catch {
          // keep the raw output as evidence
        }
        return { raw, parsed };
      };
      const hit = inspect(marker);
      t.evidence('inspect-hit.txt', hit.raw);
      const matched = (hit.parsed?.phases ?? []).flatMap((phase) => phase.matchedFields ?? []);
      t.check(
        '标记命中 input.before 且 sameTarget 为 true',
        hit.parsed?.sameTarget === true && matched.includes('input.before'),
        hit.parsed
          ? `sameTarget=${hit.parsed.sameTarget} 命中字段 ${[...new Set(matched)].join('、') || '无'}`
          : brief(hit.raw, 300),
      );
      const miss = inspect(`不存在的标记${Date.now().toString(36)}`);
      t.evidence('inspect-miss.txt', miss.raw);
      t.check(
        '不存在的标记返回 markerFound: false',
        miss.parsed?.markerFound === false,
        brief(JSON.stringify(miss.parsed ?? {}) || miss.raw, 300),
      );
    },
  },
];
