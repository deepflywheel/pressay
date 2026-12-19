/**
 * Desktop acceptance cases about where a result lands: the delivery judging rule itself (T17) and
 * the two focus-change cases that are judged by it (T3, T4).
 *
 * `judgeDelivery` never trusts one source. The diagnostic log says what the application believes
 * it did; the target's text, the clipboard, the history, and the notice say what happened. Every
 * disagreement between them is a named defect.
 */
import { brief } from '../report.mjs';
import { sleep } from './host-shared.mjs';

const CLIPBOARD_SENTINEL = '交付判定用例剪贴板原内容';
const PHRASE_ONE = '周四上午十点在三号会议室评审新版方案';
const PHRASE_TWO = '请把会议纪要在今天下班之前发给大家';
// UNVERIFIED: that the synthetic click of `ui.click` triggers the notice's copy action.
/** Label of the notice's copy action in every interface language (`action.copy_again`). */
const COPY_AGAIN = ['重新复制', '重新複製', 'Copy Again'];
const occurrences = (text, part) => (part ? text.split(part).length - 1 : 0);

/** What changed between two readings of one text: where, what went away, what came in. */
function difference(before, after) {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  return {
    at: head,
    removed: before.slice(head, before.length - tail),
    added: after.slice(head, after.length - tail),
  };
}

/**
 * Judges one delivery by the T17 rule.
 *
 * `run` is what `t.voice` returned, `before`/`after` the target's text around the task,
 * `expected` whether the target was writable (`inserted`) or not (`fallback`), `clipboardBefore`
 * the text the clipboard held before the task. Optional: `label` prefixes the check names,
 * `caret` is where the text had to land (`'end'` or an offset into `before`), and `others` lists
 * places that must stay untouched (`{ name, before, after }`).
 *
 * Adds the checks to `t` and returns what it found, including the list of defects.
 */
export async function judgeDelivery(
  t,
  { run, before, after, expected, clipboardBefore, label = '', caret = 'end', others = [] },
) {
  const { host } = t;
  const named = (name) => (label ? `${label}：${name}` : name);
  const clipboard = host.pasteboard.getText();
  const retention = (await t.preferences()).historyRetention;
  const entries = (await t.history(5)).filter(
    (entry) => Date.parse(entry.createdAt) >= run.startedAt,
  );
  const entry = entries[0] ?? null;
  const alert = await host.bridge('window.pressay.alerts.get()').catch(() => null);
  const alertText = (await host.ui.isOpen('alert.html').catch(() => false))
    ? await host.ui.text('alert.html').catch(() => '')
    : '';
  // The text of this task: the history holds it unless the user keeps no history, and then the
  // fallback notice carries it.
  const result = entry?.text || (alert?.id?.startsWith('delivery.') ? alert.body : null) || null;
  const outcome = run.outcome;
  const completions = run.events.filter((event) => event.name === 'voice.delivery.completed');
  const injections = run.events.filter(
    (event) =>
      event.name === 'voice.delivery.injection' &&
      event.attributes['voice.injection_outcome'] === 'injected',
  );
  const change = difference(before, after);
  const wrote = after !== before;
  const strayed = others.filter((other) => other.before !== other.after);
  const position = caret === 'end' ? before.length : caret;

  const defects = [];
  // Silent loss: somebody claims a delivery that cannot be found anywhere.
  if (outcome === null) {
    defects.push(`静默丢失：日志没有交付判定（终态 ${run.terminal ?? '无'}）`);
  } else if (outcome === 'inserted' && !wrote && strayed.length === 0) {
    defects.push('静默丢失：日志判定已写入，目标读回却没有任何变化');
  } else if (outcome === 'clipboard' && !wrote && result !== null && clipboard !== result) {
    defects.push(`静默丢失：日志判定已复制，剪贴板里却不是本次结果（${brief(clipboard, 40)}）`);
  } else if (outcome === 'blocked') {
    defects.push('交付受阻：既没有写入目标，也没有复制到剪贴板');
  } else if (outcome === 'aborted') {
    defects.push('交付被中止：没有人取消，日志却判定为中止');
  }
  // Wrong place.
  for (const other of strayed) {
    defects.push(`写错位置：${other.name}被改动（${brief(other.after, 60)}）`);
  }
  if (wrote && change.removed.length > 0) {
    defects.push(`写错位置：目标原有内容被改掉（少了「${brief(change.removed, 40)}」）`);
  } else if (wrote && change.at !== position) {
    defects.push(`写错位置：正文落在偏移 ${change.at}，光标在 ${position}`);
  }
  // Stale clipboard pasted instead of the result.
  if (clipboardBefore && !(result ?? '').includes(clipboardBefore)) {
    const pasted = [
      ...(wrote && change.added.includes(clipboardBefore) ? ['目标'] : []),
      ...strayed
        .filter(
          (other) =>
            other.after.includes(clipboardBefore) && !other.before.includes(clipboardBefore),
        )
        .map((other) => other.name),
    ];
    if (pasted.length > 0)
      defects.push(`粘出旧剪贴板：${pasted.join('、')}里出现任务前的剪贴板内容`);
  }
  // Duplicates.
  if (completions.length > 1) defects.push(`重复交付：日志有 ${completions.length} 次交付判定`);
  if (injections.length > 1) defects.push(`重复交付：日志有 ${injections.length} 次写入`);
  if (result && occurrences(change.added, result) > 1) {
    defects.push(`重复交付：正文在目标里出现 ${occurrences(change.added, result)} 次`);
  }
  if (entries.length > 1) defects.push(`重复记录：历史为本次任务新增了 ${entries.length} 条`);
  // Truncation or extra content.
  if (wrote && result && change.added !== result && change.removed.length === 0) {
    if (change.added.length > 0 && result.includes(change.added)) {
      defects.push(`截断：目标只收到 ${change.added.length}/${result.length} 字`);
    } else if (occurrences(change.added, result) === 1) {
      defects.push(`多出内容：目标里除正文外还多了 ${change.added.length - result.length} 字`);
    } else if (occurrences(change.added, result) === 0) {
      defects.push(`内容不符：目标新增的文字不是本次结果（${brief(change.added, 40)}）`);
    }
  }
  // Written, yet reported as a fallback.
  if (wrote && result && change.added.includes(result) && outcome !== 'inserted') {
    defects.push(`误报：正文实际已写入目标，日志却判定为 ${outcome}`);
  }

  if (expected === 'inserted') {
    if (result === null && retention === 'never') {
      t.skip(
        named('光标处恰好出现完整正文'),
        '历史保留设置为「从不」，没有可与目标逐字对照的正文；开启历史保留后重跑',
      );
    } else {
      t.check(
        named('光标处恰好出现完整正文'),
        result !== null &&
          change.added === result &&
          change.removed.length === 0 &&
          change.at === position,
        `目标新增 ${change.added.length} 字，正文 ${result?.length ?? 0} 字：${brief(change.added, 60)}`,
      );
    }
    t.check(
      named('不误报兜底'),
      outcome === 'inserted',
      outcome === 'inserted'
        ? ''
        : `交付判定 ${outcome}${wrote ? '' : '；可编辑目标出现兜底，记兼容缺口'}`,
    );
    if (clipboardBefore === undefined) {
      t.skip(named('原剪贴板还原'), '调用方没有提供任务前的剪贴板内容');
    } else {
      t.check(named('原剪贴板还原'), clipboard === clipboardBefore, brief(clipboard, 60));
    }
  } else {
    t.check(
      named('原目标不变'),
      !wrote && strayed.length === 0,
      wrote ? brief(after, 80) : strayed.map((other) => other.name).join('、'),
    );
    t.check(
      named('通知提供完整结果'),
      result !== null &&
        alert?.id === 'delivery.clipboard-fallback' &&
        alert.body === result &&
        alertText.replace(/\s/gu, '').includes(result.replace(/\s/gu, '')),
      `通知 ${alert?.id ?? '无'}，窗口文字：${brief(alertText, 80)}`,
    );
    if (retention === 'never') {
      t.check(
        named('按保留设置存入历史'),
        entries.length === 0,
        `保留设置为「从不」，历史却新增 ${entries.length} 条`,
      );
    } else {
      t.check(
        named('按保留设置存入历史'),
        entry?.status === 'copied' && entry.text.length > 0,
        entry ? `${entry.status}：${brief(entry.text, 60)}` : '历史没有本次记录',
      );
    }
    t.check(named('剪贴板保留结果'), result !== null && clipboard === result, brief(clipboard, 60));
  }
  t.check(
    named('无静默丢失、写错位置、粘出旧剪贴板、重复交付或误报'),
    defects.length === 0,
    defects.join('；'),
  );
  t.note(`delivery${label ? `-${label}` : ''}`, {
    expected,
    outcome,
    completions: completions.length,
    injections: injections.length,
    change,
    clipboard,
    history: entries.map((item) => ({ id: item.id, status: item.status, text: item.text })),
    alert: alert ? { id: alert.id, body: alert.body ?? null } : null,
    defects,
  });
  return { result, entry, alert, clipboard, change, defects };
}

export const CASES = [
  {
    id: 'T3',
    title: 'Focus leaves the input inside the same application',
    platforms: ['darwin'],
    async run(t) {
      const { host } = t;
      await host.editor.open('同应用移焦用例的原文');
      host.keys.caretToEnd();
      const before = host.editor.get();
      host.pasteboard.setText(CLIPBOARD_SENTINEL);
      let area = null;
      try {
        const run = await t.voice({
          say: PHRASE_ONE,
          expectFrontmost: host.editorName,
          beforeStop: async () => {
            area = await host.editor.readOnlyArea();
          },
          timeout: 30,
        });
        const after = host.editor.get();
        t.note('read-only-area', area);
        t.note('frontmost-after-delivery', host.frontmost());
        t.check('原输入框不变', after === before, brief(after));
        t.check(
          '不误报已写入',
          run.outcome !== null && run.outcome !== 'inserted',
          `交付判定 ${run.outcome}`,
        );
        await judgeDelivery(t, {
          run,
          before,
          after,
          expected: 'fallback',
          clipboardBefore: CLIPBOARD_SENTINEL,
          label: '完整结果按 T17 兜底交付',
        });
        t.evidence('events.json', run.events);
      } finally {
        host.editor.leaveReadOnlyArea();
      }
    },
  },
  {
    id: 'T4',
    title: 'Focus moves to another application',
    platforms: ['darwin'],
    async run(t) {
      const { host } = t;
      try {
        await host.second.open();
        const secondBefore = host.second.get();
        await host.editor.open('应用甲的原文');
        host.keys.caretToEnd();
        const before = host.editor.get();
        host.pasteboard.setText(CLIPBOARD_SENTINEL);
        const run = await t.voice({
          say: PHRASE_TWO,
          expectFrontmost: host.editorName,
          beforeStop: async () => {
            await host.second.activate();
          },
          timeout: 30,
        });
        const after = host.editor.get();
        const secondAfter = host.second.get();
        const [latest] = await t.history(1);
        const result = Date.parse(latest?.createdAt ?? 0) >= run.startedAt ? latest.text : null;
        t.note('application-a', after);
        t.note('application-b', secondAfter);
        t.check(
          '只写入 B',
          run.outcome === 'inserted' && secondAfter !== secondBefore && after === before,
          `交付判定 ${run.outcome}；B：${brief(secondAfter, 60)}`,
        );
        t.check('A 不变', after === before, brief(after));
        t.check(
          '内容完整且不重复',
          result !== null &&
            result.length > 0 &&
            secondAfter === secondBefore + result &&
            occurrences(secondAfter, result) === 1,
          `B ${secondAfter.length - secondBefore.length} 字，正文 ${result?.length ?? 0} 字`,
        );
        await judgeDelivery(t, {
          run,
          before: secondBefore,
          after: secondAfter,
          expected: 'inserted',
          clipboardBefore: CLIPBOARD_SENTINEL,
          label: '按 T17 判定 B',
          others: [{ name: '应用 A', before, after }],
        });
        t.evidence('events.json', run.events);
      } finally {
        host.second.close();
      }
    },
  },
  {
    id: 'T17',
    title: 'Delivery verdict cross-check',
    async run(t) {
      const { host } = t;

      // An editable target: the caret sits at the end of existing text.
      await host.editor.open('交付判定用例的原文。');
      host.keys.caretToEnd();
      const editableBefore = host.editor.get();
      host.pasteboard.setText(CLIPBOARD_SENTINEL);
      const editable = await t.voice({ say: PHRASE_ONE, expectFrontmost: host.editorName });
      await judgeDelivery(t, {
        run: editable,
        before: editableBefore,
        after: host.editor.get(),
        expected: 'inserted',
        clipboardBefore: CLIPBOARD_SENTINEL,
        label: '可编辑目标',
      });

      // No target: before the stop the foreground moves to a place that takes no text.
      await host.editor.open('无目标用例的原文。');
      host.keys.caretToEnd();
      const before = host.editor.get();
      host.pasteboard.setText(CLIPBOARD_SENTINEL);
      const fallback = await t.voice({
        say: PHRASE_TWO,
        expectFrontmost: host.editorName,
        beforeStop: () => host.away(),
        timeout: 30,
      });
      const judged = await judgeDelivery(t, {
        run: fallback,
        before,
        after: host.editor.get(),
        expected: 'fallback',
        clipboardBefore: CLIPBOARD_SENTINEL,
        label: '无目标',
      });

      // The notice must hand the result back even after the clipboard moved on: overwrite the
      // clipboard, use the notice's copy action, and paste where the user would.
      const overwritten = '兜底之后被别的内容覆盖';
      host.pasteboard.setText(overwritten);
      let copyLabel = null;
      for (const candidate of COPY_AGAIN) {
        if (await host.ui.exists('alert.html', candidate).catch(() => false)) {
          copyLabel = candidate;
          break;
        }
      }
      if (copyLabel === null || judged.result === null) {
        t.fail(
          '无目标：完整结果可从通知复制并粘贴',
          copyLabel === null ? '通知窗口里没有「重新复制」动作' : '没有可对照的本次结果',
        );
      } else {
        await host.ui.click('alert.html', copyLabel);
        await sleep(500);
        const copied = host.pasteboard.getText();
        await host.editor.activate();
        host.keys.caretToEnd();
        host.keys.paste();
        await sleep(800);
        host.keys.release();
        const pasted = host.editor.get();
        t.check(
          '无目标：完整结果可从通知复制并粘贴',
          copied === judged.result && pasted === before + judged.result,
          copied === judged.result
            ? `粘贴后：${brief(pasted, 80)}`
            : `通知复制出的是：${brief(copied, 60)}`,
        );
      }
      t.skip(
        '受权限限制时的交付',
        '需要一个以管理员权限运行的目标窗口，本脚本不提升权限；由 T16 的管理员窗口场景按本规则判定',
      );
      t.evidence('events.json', [...editable.events, ...fallback.events]);
    },
  },
];
