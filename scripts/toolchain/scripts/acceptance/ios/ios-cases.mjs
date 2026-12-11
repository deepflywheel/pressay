/**
 * iPhone acceptance cases a script can judge. Each mirrors one checklist entry by identifier.
 * Content quality is not judged here; these cases judge entry, delivery, boundaries, and history.
 */
import { brief, createChecks } from '../report.mjs';
import { sleep } from './ios-host.mjs';

const JIA = '今天下午三点在二号会议室开项目周会';
const YI = '请大家提前准备好本周的进度和风险';

export function createContext(host, evidenceDirectory) {
  const { START, STOP, CANCEL, COMMAND } = host.labels;
  const context = {
    ...createChecks(evidenceDirectory),
    host,

    async shot(name) {
      const png = await host.screenshot();
      if (png) context.evidence(`${name}.png`, png);
    },

    /**
     * One keyboard voice task in Notes: start key, the microphone file plays from the moment
     * capture opens, then stop (or cancel) and poll the note for a change.
     */
    async voice({ mode = 'dictation', say, silence, tail = 1.2, end = 'stop', wait = 30 }) {
      const rendered = silence ? host.speech.silence(silence) : host.speech.render(say);
      host.speech.load(rendered.file);
      const before = await host.notes.text();
      const started = await host.op({
        op: 'tap',
        app: 'com.apple.mobilenotes',
        label: mode === 'command' ? COMMAND : START,
        timeout: 4,
      });
      if (!started.ok) throw new Error(`cannot start ${mode}: ${started.error}`);
      await sleep((rendered.seconds + tail) * 1000);
      const buttons = await host.notes.buttons();
      const stopLabel = buttons.find((label) => label.includes(STOP));
      const recording = Boolean(stopLabel);
      const during = await host.notes.text();
      let changedMs = null;
      let unchangedMs = 0;
      let after = during;
      if (recording) {
        await host.op({
          op: 'tap',
          app: 'com.apple.mobilenotes',
          label: end === 'cancel' ? CANCEL : stopLabel,
          timeout: 4,
        });
        const stoppedAt = Date.now();
        while (Date.now() - stoppedAt < wait * 1000) {
          const readAt = Date.now() - stoppedAt;
          after = await host.notes.text();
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

export const CASES = [
  {
    id: 'D2',
    title: 'Delivery matches history',
    async run(t) {
      const { host } = t;
      await host.notes.open();
      const run = await t.voice({ say: JIA });
      await t.shot('delivered');
      const added = run.after.startsWith(run.before)
        ? run.after.slice(run.before.length)
        : run.after;
      t.check('录音已开始', run.recording);
      t.check('录音中不写字', run.during === run.before, brief(run.during));
      t.check('在光标处写入一次完整结果', added.length > 0, brief(added));
      // One read of the note through the driver takes several hundred milliseconds, so the write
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
      await host.notes.open();
      await host.notes.type('取消前的原文');
      const run = await t.voice({ say: YI, end: 'cancel', tail: -1.5 });
      await t.shot('after-cancel');
      t.check('录音已开始', run.recording);
      t.check('取消后 20 秒内不写入输入框、不自动补写', run.after === run.before, brief(run.after));
      t.check('键盘回到待命', (await host.notes.buttons()).includes(host.labels.START));
      const [latest = ''] = await host.app.history(1);
      t.check('已说内容可从历史找回', latest.includes('准备好'), `历史最新一条：${brief(latest)}`);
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
      await host.notes.open();
      await host.notes.type('无声任务的原文');
      const run = await t.voice({ silence: 3, tail: 0.5, wait: 8 });
      await t.shot('after-silence');
      t.check('录音已开始', run.recording);
      t.check('不写入', run.after === run.before, brief(run.after));
      t.check('静默回到待命，不跳转', (await host.notes.buttons()).includes(host.labels.START));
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
      await host.notes.open();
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
      t.skip('草稿保持未发送', '备忘录没有发送动作；聊天宿主的发送边界由聊天样本判定');
    },
  },
];
