/**
 * Mobile keyboard acceptance cases a script can judge, shared by the iPhone, Android and HarmonyOS runners.
 * A host supplies `target` (the application typed into), `keyboard` (the Pressay keyboard's
 * labelled buttons), `app.history`, `speech`, and `screenshot`. Each mirrors one checklist entry by identifier.
 * Content quality is not judged here; these cases judge entry, delivery, boundaries, and history.
 */
import { brief, createChecks } from '../report.mjs';
import { CASES as APP_CASES } from './cases-app.mjs';
import { CASES as MORE_CASES } from './cases-more.mjs';
import { CASES as VOICE_CASES } from './cases-voice.mjs';
import { sleep } from './util.mjs';

export { sleep };

const JIA = '今天下午三点在二号会议室开项目周会';
const YI = '请大家提前准备好本周的进度和风险';

export function createContext(host, evidenceDirectory) {
  const { START, STOP, CANCEL, COMMAND } = host.labels;
  const context = {
    ...createChecks(evidenceDirectory),
    host,

    async shot(name) {
      const png = await host.screenshot();
      if (png) context.evidence(`${name}.${host.screenshotExtension ?? 'png'}`, png);
    },

    /**
     * One keyboard voice task in the target: start key, the microphone file plays from the moment
     * capture opens, then stop (or cancel) and poll the target text for a change.
     */
    async voice({ mode = 'dictation', say, silence, tail = 1.2, end = 'stop', wait = 30 }) {
      const rendered = silence ? host.speech.silence(silence) : host.speech.render(say);
      host.speech.load(rendered.file);
      const before = await host.target.text();
      const started = await host.keyboard.tap(mode === 'command' ? COMMAND : START);
      if (!started.ok) throw new Error(`cannot start ${mode}: ${started.error}`);
      await sleep((rendered.seconds + tail) * 1000);
      const recording = await host.keyboard.has(STOP);
      const during = await host.target.text();
      let changedMs = null;
      let unchangedMs = 0;
      let after = during;
      if (recording) {
        await host.keyboard.tap(end === 'cancel' ? CANCEL : STOP);
        const stoppedAt = Date.now();
        while (Date.now() - stoppedAt < wait * 1000) {
          const readAt = Date.now() - stoppedAt;
          after = await host.target.text();
          if (after === during) unchangedMs = readAt;
          if (after !== during) {
            changedMs = Date.now() - stoppedAt;
            break;
          }
          if (end === 'cancel' && Date.now() - stoppedAt > 20_000) break;
          await sleep(200);
        }
      }
      return { before, during, after, recording, changedMs, unchangedMs };
    },
  };
  return context;
}

const CORE_CASES = [
  {
    id: 'D2',
    title: 'Delivery matches history',
    async run(t) {
      const { host } = t;
      await host.target.open();
      const run = await t.voice({ say: JIA });
      await t.shot('delivered');
      const added = run.after.startsWith(run.before)
        ? run.after.slice(run.before.length)
        : run.after;
      t.check('录音已开始', run.recording);
      t.check('录音中不写字', run.during === run.before, brief(run.during));
      t.check('在光标处写入一次完整结果', added.length > 0, brief(added));
      // One read of the target through the driver takes several hundred milliseconds, so the write
      // is only known to fall between the last unchanged read and the first changed one.
      const window = `写入落在停止后 ${run.unchangedMs}～${run.changedMs} ms 之间`;
      if (run.changedMs !== null && run.changedMs <= 2000) t.pass('停止后 2 秒内写入', window);
      else if (run.changedMs === null || run.unchangedMs > 2000)
        t.fail('停止后 2 秒内写入', window);
      else t.skip('停止后 2 秒内写入', `${window}，读取间隔跨过 2 秒界线`);
      t.check('不追加换行', !added.endsWith('\n'), brief(added));
      const [latest = ''] = await host.app.history(1);
      t.check(
        '历史与交付逐字一致',
        added.length > 0 && latest === added,
        `历史最新一条：${brief(latest)}`,
      );
      t.skip('释放麦克风', '文件语料下采音由文件替换，麦克风指示由真实麦克风冒烟判定');
    },
  },
  {
    id: 'D7',
    title: 'Cancel and late result',
    async run(t) {
      const { host } = t;
      const earlier = await host.app.history(2);
      await host.target.open();
      await host.target.type('Text before the cancelled task. ');
      const run = await t.voice({ say: YI, end: 'cancel', tail: -1.5 });
      await t.shot('after-cancel');
      t.check('录音已开始', run.recording);
      t.check('取消后 20 秒内不写入输入框、不自动补写', run.after === run.before, brief(run.after));
      t.check('键盘回到待命', await host.keyboard.has(host.labels.START));
      // How much was captured before the cancel differs by platform, so the entry is identified as
      // new (the earlier newest entry is now second) and as the opening of what was said.
      const [latest = '', second] = await host.app.history(2);
      const spoken = latest.replace(/[\p{P}\s]/gu, '');
      t.check(
        '已说内容可从历史找回',
        second === earlier[0] && spoken.length >= 3 && YI.startsWith(spoken.slice(0, 3)),
        `历史最新一条：${brief(latest)}`,
      );
      t.skip('不修改剪贴板', '脚本读不到设备剪贴板');
      t.skip('麦克风释放', '同 D2');
    },
  },
  {
    id: 'D8',
    title: 'Silent task',
    async run(t) {
      const { host } = t;
      const historyBefore = await host.app.history(3);
      await host.target.open();
      await host.target.type('Text before the silent task. ');
      const run = await t.voice({ silence: 3, tail: 0.5, wait: 8 });
      await t.shot('after-silence');
      t.check('录音已开始', run.recording);
      t.check('不写入', run.after === run.before, brief(run.after));
      t.check('静默回到待命，不跳转', await host.keyboard.has(host.labels.START));
      const historyAfter = await host.app.history(3);
      t.check(
        '不新增历史',
        historyBefore.length > 0 && JSON.stringify(historyAfter) === JSON.stringify(historyBefore),
        `历史最新一条：${brief(historyAfter[0] ?? '')}`,
      );
    },
  },
  {
    id: 'C11',
    title: 'Command without a selection writes new text',
    async run(t) {
      const { host } = t;
      if (host.limits?.command) {
        // Not judged rather than failed: the corpus cannot reach this platform's command capture.
        for (const name of ['录音已开始', '在光标处写入一次结果', '草稿保持未发送']) {
          t.skip(name, host.limits.command);
        }
        return;
      }
      await host.target.open();
      const run = await t.voice({
        mode: 'command',
        say: '写一句请同事周五下午三点参加项目会的通知',
        wait: 45,
      });
      await t.shot('delivered');
      t.check('录音已开始', run.recording);
      t.check(
        '在光标处写入一次结果',
        run.changedMs !== null && run.after.length > run.before.length,
        brief(run.after),
      );
      t.skip('草稿保持未发送', '目标应用没有发送动作；聊天宿主的发送边界由聊天样本判定');
    },
  },
];

/** Cases a host cannot run at all name the capability in `needs`; the runner reports them as not judged. */
export const CASES = [...CORE_CASES, ...VOICE_CASES, ...APP_CASES, ...MORE_CASES];
