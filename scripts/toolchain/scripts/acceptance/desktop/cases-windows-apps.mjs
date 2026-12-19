/**
 * Windows application positions: the Windows matrix (T16), and the Windows halves of the
 * read-only selection case (C5) and the common-application case (T19), which `cases-apps.mjs`
 * hands over to on Windows.
 *
 * Only applications already on the machine are used and nothing is installed. A position is read
 * back through UI Automation (`host.focused()`); a run box, address bar, search box or terminal is
 * left with Escape (or its line cleared) so nothing typed there is ever run. Positions that need a
 * signed-in account, an elevated window (a UAC prompt cannot be answered by a script) or an
 * application the machine lacks are recorded as not judged with that reason.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { brief } from '../report.mjs';
import { judgeDelivery } from './cases-delivery.mjs';
import { sleep } from './host-shared.mjs';

const SENTINEL = 'Windows 应用矩阵剪贴板原内容';
const PHRASE = '明天上午九点在三楼会议室讨论预算';
const PARAGRAPHS = '第一段是会议时间。换段。第二段是会议地点。';
const BROWSERS = {
  chrome: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  msedge: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  firefox: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
};

const combo = (host, ...names) =>
  host.keys.sequence([
    ...names.map((name) => ({ down: name })),
    { wait: 60 },
    ...names.toReversed().map((name) => ({ up: name })),
  ]);
const press = (host, name) => combo(host, name);
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Sample pages, written once into the work directory. */
function pages(host) {
  const directory = path.join(host.options.workDir, 'windows-samples');
  mkdirSync(directory, { recursive: true });
  const page = (name, body) => {
    const file = path.join(directory, name);
    writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>${name}</title>${body}`);
    return file;
  };
  const focusByHash = `<script>addEventListener('load',()=>{const el=document.getElementById(location.hash.slice(1));if(el){el.focus();if(el.isContentEditable){const r=document.createRange();r.selectNodeContents(el);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);}}});</script>`;
  return {
    directory,
    editors: page(
      'editors.html',
      `<input id="input" style="width:40em"><br><textarea id="textarea" rows="4" cols="60"></textarea><br>` +
        `<input id="search" type="search" placeholder="站内搜索"><br>` +
        `<div id="rich" contenteditable="true" style="border:1px solid #888;min-height:4em"></div>${focusByHash}`,
    ),
    rewrite: page(
      'rewrite.html',
      '<p>我们这个项目在接下来的这段时间里面，需要大家一起共同努力来把各项准备工作都尽快地完成好。</p>',
    ),
  };
}

/**
 * Reads a browser field by select-all and copy: Chrome does not expose page text to UI
 * Automation unless its accessibility mode is on. The clipboard is put back afterwards so the
 * delivery judgement still sees what the task left there.
 */
function readByCopy(host) {
  return async () => {
    const kept = host.pasteboard.getText();
    host.pasteboard.setText('');
    combo(host, 'lctrl', 'a');
    combo(host, 'lctrl', 'c');
    await sleep(400);
    const text = host.pasteboard.getText();
    press(host, 'end');
    host.pasteboard.setText(kept);
    return text;
  };
}

/** One delivery into whatever has the focus, judged by the T17 rule; null when unreadable. */
async function deliverInto(t, position, { say = PHRASE } = {}) {
  const { host } = t;
  const read = position.read ?? (() => host.focused().value);
  const before = await read();
  if (before === null && position.expected === 'inserted') {
    t.skip(position.name, '该位置不向 UI Automation 暴露文字，脚本读不回目标');
    return null;
  }
  host.pasteboard.setText(SENTINEL);
  const run = await t.voice({ say, expectFrontmost: position.process, timeout: 40 });
  await sleep(800);
  // Copy-based reads change the clipboard for a moment: judge the clipboard first.
  const clipboardAfter = host.pasteboard.getText();
  const after = await read();
  host.pasteboard.setText(clipboardAfter);
  const judged = await judgeDelivery(t, {
    run,
    before: before ?? '',
    after: after ?? '',
    expected: position.expected,
    clipboardBefore: SENTINEL,
    label: position.name,
  });
  t.evidence(`events-${position.id}.json`, run.events);
  return { run, before, after, ...judged };
}

/** Runs positions in order; each leaves its window with `close`, even after an error. */
async function runPositions(t, positions) {
  const { host } = t;
  for (const position of positions) {
    if (position.missing) {
      t.skip(position.name, position.missing);
      continue;
    }
    try {
      const opened = await position.open(host);
      if (opened === false) {
        t.skip(position.name, '本机未安装该应用');
        continue;
      }
      await t.shot?.(`${position.id}-before`);
      const result = await deliverInto(t, position, position.speech);
      await t.shot?.(`${position.id}-after`);
      if (result && position.after) await position.after(t, result);
    } catch (error) {
      t.check(position.name, false, `脚本执行出错：${error.message}`);
    } finally {
      if (position.close) await position.close(host).catch(() => {});
    }
  }
}

/** Opens a file or address in a browser with an element focused; false when it is absent. */
async function openInBrowser(host, browser, file, hash = '') {
  if (!existsSync(BROWSERS[browser])) return false;
  // Not spawnSync: a browser that was not running stays in the foreground of this call.
  spawn(BROWSERS[browser], [`file:///${file.replace(/\\/gu, '/')}${hash ? `#${hash}` : ''}`], {
    detached: true,
    stdio: 'ignore',
  }).unref();
  await sleep(2500);
  await host.apps.activate(browser);
  await sleep(800);
  return true;
}

/** Closes the sample tab (Ctrl+W) only when the front window shows a sample page. */
const closeTab = async (host) => {
  if (/\.html/u.test(host.focus())) combo(host, 'lctrl', 'w');
  await sleep(600);
};

/** Closes the front Explorer window only when it shows the samples folder. */
const closeExplorer = async (host) => {
  press(host, 'escape');
  await sleep(300);
  if (/windows-samples|rename/u.test(host.focus())) combo(host, 'lalt', 'f4');
  await sleep(300);
};

const notJudged = (names, reason) => names.map((name) => ({ name, missing: reason }));

/** The T16 positions on this machine. */
function windowsPositions(host) {
  const files = pages(host);
  const escapeOut = async () => {
    press(host, 'escape');
    await sleep(500);
  };
  const editable = (browser, id, name) => ({
    id: `${browser}-${id}`,
    name: `${browser} ${name}`,
    process: browser,
    expected: 'inserted',
    open: (it) => openInBrowser(it, browser, files.editors, id),
    read: readByCopy(host),
    close: closeTab,
  });
  const renameDir = path.join(files.directory, 'rename');
  mkdirSync(renameDir, { recursive: true });
  return [
    {
      id: 'notepad',
      name: '记事本：多段内容保留段落',
      process: 'Notepad',
      expected: 'inserted',
      open: async (it) => it.editor.open(''),
      read: () => host.editor.get(),
      speech: { say: PARAGRAPHS },
      close: async (it) => it.editor.closeAll(),
    },
    {
      id: 'run',
      name: '运行框（Win+R）：写入且不执行',
      process: 'explorer',
      expected: 'inserted',
      async open(it) {
        combo(it, 'lwin', 'r');
        await sleep(1200);
        // Clear whatever the box remembers from the user's last run.
        combo(it, 'lctrl', 'a');
        press(it, 'delete');
        await sleep(300);
      },
      close: escapeOut,
    },
    {
      id: 'explorer-address',
      name: '资源管理器地址栏：写入且不跳转',
      process: 'explorer',
      expected: 'inserted',
      async open(it) {
        spawn('explorer.exe', [files.directory], { detached: true, stdio: 'ignore' }).unref();
        await sleep(2000);
        combo(it, 'lalt', 'd');
        await sleep(500);
        combo(it, 'lctrl', 'a');
        press(it, 'delete');
        await sleep(300);
      },
      close: closeExplorer,
    },
    {
      id: 'explorer-rename',
      name: '资源管理器文件重命名：写入且不提交',
      process: 'explorer',
      expected: 'inserted',
      async open(it) {
        const file = path.join(renameDir, 'rename-me.txt');
        writeFileSync(file, 'sample');
        spawn('explorer.exe', ['/select,', file], { detached: true, stdio: 'ignore' }).unref();
        await sleep(2000);
        press(it, 'f2');
        await sleep(600);
        // The rename box selects the stem; delivery would replace it, so start from empty.
        combo(it, 'lctrl', 'a');
        press(it, 'delete');
        await sleep(300);
      },
      close: closeExplorer,
    },
    {
      id: 'start-search',
      name: '开始菜单搜索：写入且不打开结果',
      expected: 'inserted',
      async open(it) {
        press(it, 'lwin');
        await sleep(1500);
      },
      close: escapeOut,
    },
    ...notJudged(
      ['设置的搜索框'],
      '设置窗口的搜索框没有可靠的键盘入口，点按坐标随窗口尺寸变化，未脚本化',
    ),
    ...notJudged(['便笺'], '便笺随用户的微软账户同步，写入会进入用户自己的便笺'),
    editable('chrome', 'input', '普通输入框'),
    editable('chrome', 'textarea', '多行文本框'),
    editable('chrome', 'search', '站内搜索框'),
    editable('chrome', 'rich', '富文本编辑器（本地 contenteditable）'),
    editable('msedge', 'input', '普通输入框'),
    editable('msedge', 'rich', '富文本编辑器（本地 contenteditable）'),
    editable('firefox', 'input', '普通输入框'),
    {
      id: 'cmd',
      name: '旧版控制台 cmd：写入且不执行',
      // The console buffer pads every line with spaces to the window width.
      read: () => (host.focused().value ?? '').replace(/[ \t]+$/gmu, '').trimEnd(),
      expected: 'inserted',
      async open(it) {
        spawnSync(
          'cmd.exe',
          ['/c', 'start', '"acc-cmd"', 'cmd.exe', '/k', 'cd /d', files.directory],
          {
            detached: true,
            stdio: 'ignore',
          },
        );
        await sleep(2000);
        await it.apps.activate('cmd').catch(() => {});
        await sleep(500);
      },
      async close(it) {
        press(it, 'escape');
        await sleep(300);
        // The title changes once the prompt runs; find the console by its own command line.
        const directory = files.directory.replace(/'/gu, "''");
        spawnSync('powershell', [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { $_.CommandLine -like '*/k*' -and $_.CommandLine -like '*${directory}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
        ]);
      },
    },
    ...notJudged(
      ['Word、Excel、PowerPoint', 'Outlook 经典版与新版', 'WPS 文字与表格', 'Electron 与聊天软件'],
      '本机未装或需要用户已登录的账户，写入可能进入用户的真实文档或会话',
    ),
    ...notJudged(
      ['Sublime Text、Notepad++、EmEditor、010 Editor', 'IntelliJ IDEA 或 PyCharm、Visual Studio'],
      '本机未安装（按约定不安装新应用）',
    ),
    ...notJudged(
      ['Windows Terminal 里的 PowerShell 与 WSL'],
      'Windows Terminal 的文本不经 UI Automation 的值模式暴露，读不回写入结果',
    ),
    ...notJudged(['远程桌面、WSLg、虚拟机里的记事本'], '本机没有准备远程目标与虚拟机'),
  ];
}

/** Pressay running with normal rights, a window running elevated: needs a UAC prompt. */
const ELEVATED =
  '以管理员身份打开记事本与 PowerShell 要过 UAC 提示，安全桌面上的提示脚本无法应答，须人工执行';

export const CASES = [
  {
    id: 'T16',
    title: 'Windows application compatibility',
    async run(t) {
      const { host } = t;
      const criteria = [
        '按 Windows 矩阵执行全部程序位置：结果符合 T17，聊天不发送、终端不执行，多段内容保留段落与空行',
        '普通权限向管理员权限窗口口述：明确兜底而非误报写入',
      ];
      if (process.platform !== 'win32') {
        for (const name of criteria) t.skip(name, '只在 Windows 上执行');
        return;
      }
      if (typeof host.focused !== 'function') {
        for (const name of criteria) t.skip(name, '宿主未实现 focused()');
        return;
      }
      await runPositions(t, windowsPositions(host));
      t.skip(criteria[1], ELEVATED);
    },
  },
];

/** C5 on Windows: a read-only page in Edge, and PDFs in Edge's viewer. */
export async function windowsC5(t, criteria) {
  const { host } = t;
  const files = pages(host);
  if (!(await openInBrowser(host, 'msedge', files.rewrite))) {
    for (const name of criteria) t.skip(name, '本机没有 Edge');
    return;
  }
  const pageFile = files.rewrite;
  const digest = sha256(pageFile);
  combo(host, 'lctrl', 'a');
  host.pasteboard.setText(SENTINEL);
  const run = await t.voice({
    mode: 'command',
    say: '把选中的内容改写得更简洁',
    expectFrontmost: 'msedge',
    timeout: 45,
  });
  const [entry] = (await t.history(1)).filter(
    (item) => Date.parse(item.createdAt) >= run.startedAt,
  );
  await t.shot?.('edge-readonly');
  t.check(criteria[0], sha256(pageFile) === digest, '页面文件哈希不变');
  t.check(
    criteria[1],
    run.outcome !== null && run.outcome !== 'inserted',
    `交付判定 ${run.outcome}`,
  );
  await sleep(30_000);
  await closeTab(host);
  await host.editor.open('');
  host.keys.paste();
  await sleep(600);
  const pasted = host.editor.get();
  t.check(
    criteria[2],
    Boolean(entry?.text) && pasted === entry.text,
    `粘贴 ${brief(pasted)}；历史 ${brief(entry?.text ?? '')}`,
  );
  t.evidence('events-web.json', run.events);
  host.editor.closeAll();
  // PDFs printed offline by headless Edge: one from the text page, one holding only an image.
  const pdf = (name, source) => {
    const file = path.join(files.directory, name);
    if (!existsSync(file)) {
      spawnSync(BROWSERS.msedge, [
        '--headless',
        '--disable-gpu',
        // Its own profile, so a running Edge does not take the print job over.
        `--user-data-dir=${path.join(files.directory, 'edge-headless')}`,
        `--print-to-pdf=${file}`,
        '--no-pdf-header-footer',
        `file:///${source.replace(/\\/gu, '/')}`,
      ]);
    }
    return existsSync(file) ? file : null;
  };
  const png = path.join(files.directory, 'image.png');
  host.pasteboard.sampleImage(png);
  const imagePage = path.join(files.directory, 'image.html');
  writeFileSync(imagePage, `<!doctype html><img src="image.png" style="width:90%">`);
  const textPdf = pdf('text.pdf', files.rewrite);
  const imagePdf = pdf('image.pdf', imagePage);
  if (!textPdf || !imagePdf) {
    for (const name of criteria.slice(3)) t.skip(name, '无头 Edge 打印样本 PDF 失败');
    return;
  }
  const runPdf = async (file, say) => {
    const digest = sha256(file);
    await openInBrowser(host, 'msedge', file);
    await sleep(1500);
    combo(host, 'lctrl', 'a');
    const pdfRun = await t.voice({ mode: 'command', say, expectFrontmost: 'msedge', timeout: 45 });
    const [entry] = (await t.history(1)).filter(
      (item) => Date.parse(item.createdAt) >= pdfRun.startedAt,
    );
    const alert = (await host.ui.isOpen('alert.html').catch(() => false))
      ? await host.ui.text('alert.html').catch(() => '')
      : '';
    await t.shot?.(`pdf-${path.basename(file, '.pdf')}`);
    if (/\.pdf/u.test(host.focus())) combo(host, 'lctrl', 'w');
    await sleep(600);
    return { run: pdfRun, entry, alert, unchanged: sha256(file) === digest };
  };
  const textual = await runPdf(textPdf, '把选中的内容改写得更简洁');
  t.check(
    criteria[3],
    textual.unchanged &&
      textual.entry?.inputMode === 'command' &&
      Boolean(textual.entry?.text) &&
      textual.run.outcome !== 'inserted',
    `原文件${textual.unchanged ? '未变' : '被改'}；历史 ${brief(textual.entry?.text ?? '')}；交付 ${textual.run.outcome}`,
  );
  const imageOnly = await runPdf(imagePdf, '写一句邀请同事周末去公园散步的话');
  t.check(
    criteria[4],
    imageOnly.unchanged &&
      imageOnly.entry?.inputMode === 'command' &&
      Boolean(imageOnly.entry?.text) &&
      imageOnly.run.outcome !== 'inserted',
    `原文件${imageOnly.unchanged ? '未变' : '被改'}；历史 ${brief(imageOnly.entry?.text ?? '')}；交付 ${imageOnly.run.outcome}`,
  );
  t.check(
    criteria[5],
    [textual, imageOnly].every(
      (item) => item.entry?.text && item.alert.includes(item.entry.text.slice(0, 6)),
    ),
    `${brief(textual.alert)} / ${brief(imageOnly.alert)}`,
  );
  t.evidence('events-pdf.json', [...textual.run.events, ...imageOnly.run.events]);
}

/** T19 on Windows: Codex's prompt box and a Feishu document in Chrome. */
export async function windowsT19(t) {
  const { host } = t;
  const codex = host.apps.running('Codex')
    ? 'Codex 正在被本机用户使用，向它的提示词输入框写入会改动用户进行中的会话'
    : '本机未安装 Codex 桌面版';
  for (const label of ['中文「你好」', '英文「hello world」']) {
    t.skip(`Codex 提示词输入框：${label}`, codex);
    t.skip(`Chrome 飞书文档正文：${label}`, '需要已授权的飞书测试账号，本机未准备');
  }
}
