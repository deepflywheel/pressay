/**
 * Desktop acceptance cases that reach beyond the runner's own text editor: read-only selections
 * (C5), busy and coexisting targets (T8, T10, T11), the application matrices (T15, T18, T19),
 * cross-device sync of the dictionary and the interface language (H6, L3), and updates and
 * installation (I5, I6, I7).
 *
 * Host methods these cases use beyond the core set, implemented for macOS in `macos-host.mjs`:
 * `focused()` (role and text of the focused element), `apps.installed/running/activate/quit`,
 * `inputSource.get/select`. The Windows host does not implement them yet: C5 checks for
 * `focused()` and records its criteria as not judged until the Windows host gains it, and T19's
 * Windows samples are not scripted yet. H6, L3 and I5 use only the renderer bridge, the fault
 * proxy and the development backend, so they run on both systems.
 *
 * Third-party applications are used only when they are already installed, and only positions
 * that need no signed-in account of the user: a chat, mail or document position in an app signed
 * in to a real account could send or save something on the user's behalf, so those positions are
 * recorded as not judged with that reason.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { brief } from '../report.mjs';
import { judgeDelivery } from './cases-delivery.mjs';
import { devSql, openDevSession } from './dev-api.mjs';
import { windowsC5, windowsT19 } from './cases-windows-apps.mjs';
import { sleep } from './host-shared.mjs';

/** The development profile's cached client-policy verdict (never the released app's profile). */
function devPolicyCache() {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA
      : path.join(process.env.HOME ?? '', 'Library/Application Support');
  return path.join(base, 'Pressay Dev', 'client-policy.json');
}

const CLIPBOARD_SENTINEL = '应用矩阵用例剪贴板原内容';
const PHRASE = '明天上午九点在三楼会议室讨论预算';
const PINYIN_INPUT = 'com.apple.inputmethod.SCIM.ITABC';
const LATIN = /[A-Za-z]/u;
const HAN = /\p{Script=Han}/u;
const CLIPBOARD_TOOLS = ['Maccy', 'Paste', 'Raycast', 'Alfred', 'CopyClip', 'Pastebot', 'Flycut'];
const KEY_CODE = { a: 0, c: 8, h: 4, i: 34, n: 45, o: 31, l: 37, f: 3, space: 49, enter: 36 };

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const call = (host, expression) => host.bridge(expression, 'capsule.html');
const settings = (host) => call(host, 'window.pressay.settings.get()');
const updateSettings = (host, patch) =>
  call(host, `window.pressay.settings.update(${JSON.stringify(patch)})`);
const dictionaryWords = async (host) =>
  (await call(host, 'window.pressay.dictionary.list()'))
    .filter((entry) => !entry.deletedAt)
    .map((entry) => entry.word);
const sameSet = (left, right) =>
  left.length === right.length && left.every((item) => right.includes(item));

/** Skips every criterion of a case with one reason. */
/** History reads go through the main window; a case before may have left it closed. */
async function ensureHub(host) {
  if ((await host.ui.windows()).includes('hub.html')) return;
  await call(host, "window.pressay.windows.openHub('/home')");
  await host.ui.waitWindow('hub.html', 10);
}

const skipAll = (t, criteria, reason) => {
  for (const name of criteria) t.skip(name, reason);
};

/** Pages and documents the cases open, written once into the work directory. */
function samples(host) {
  const directory = path.join(host.options.workDir, 'app-samples');
  mkdirSync(directory, { recursive: true });
  const page = (name, body) => {
    const file = path.join(directory, name);
    writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>${name}</title>${body}`);
    return file;
  };
  // One editable per page, filling the window, so a click in the middle of the window focuses it.
  // The page mirrors what the editable holds into its title ("v<nonce>:" + URI-encoded text, so
  // line breaks survive the title's whitespace folding; the nonce is the URL hash of this one
  // opening, so tabs restored from earlier runs never match): browsers read their
  // tab title through scripting without Accessibility, which Chrome does not expose for its
  // content.
  const fill =
    '<style>html,body{margin:0;height:100%}#el{position:fixed;inset:0;width:100%;height:100%;box-sizing:border-box;font-size:20px;border:0}</style>';
  const mirror = (expression) =>
    `<script>const el=document.getElementById('el');const report=()=>{document.title='v'+location.hash.slice(1)+':'+encodeURIComponent(${expression})};el.addEventListener('input',report);report();</script>`;
  const frameDoc =
    "<body contenteditable=true style='margin:0;min-height:100vh;font-size:20px'><script>document.body.addEventListener('input',()=>{parent.document.title='v'+parent.location.hash.slice(1)+':'+encodeURIComponent(document.body.innerText)})</script></body>";
  return {
    directory,
    editors: {
      input: page('input.html', `${fill}<input id="el">${mirror('el.value')}`),
      textarea: page('textarea.html', `${fill}<textarea id="el"></textarea>${mirror('el.value')}`),
      search: page(
        'search.html',
        `${fill}<input id="el" type="search" placeholder="站内搜索">${mirror('el.value')}`,
      ),
      rich: page(
        'rich.html',
        `${fill}<div id="el" contenteditable="true"></div>${mirror('el.innerText')}`,
      ),
      frame: page(
        'frame.html',
        `${fill}<iframe id="el" srcdoc="${frameDoc.replaceAll('"', '&quot;')}"></iframe><script>document.title='v'+location.hash.slice(1)+':'</script>`,
      ),
    },
    readOnly: page(
      'readonly.html',
      '<p id="body">这是一段只读的网页正文，用来检查只读位置不会被误写，也不会误报已经写入。</p>',
    ),
    rewrite: page(
      'rewrite.html',
      '<p>我们这个项目在接下来的这段时间里面，需要大家一起共同努力来把各项准备工作都尽快地完成好。</p>',
    ),
  };
}

/** A PDF with selectable text (printed by Chrome) and one with an image only (made by sips). */
function pdfSamples(host, files) {
  const text = path.join(files.directory, 'text.pdf');
  const image = path.join(files.directory, 'image.pdf');
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!existsSync(text) && existsSync(chrome)) {
    spawnSync(chrome, [
      '--headless',
      '--disable-gpu',
      `--print-to-pdf=${text}`,
      '--no-pdf-header-footer',
      `file://${files.rewrite}`,
    ]);
  }
  if (!existsSync(image)) {
    const png = path.join(files.directory, 'image.png');
    host.pasteboard.sampleImage(png);
    spawnSync('sips', ['-s', 'format', 'pdf', png, '--out', image]);
  }
  return { text: existsSync(text) ? text : null, image: existsSync(image) ? image : null };
}

/**
 * One delivery into whatever has the focus, judged by the T17 rule. `sample` names the position,
 * says whether it is writable (`expected`), and how to read it back (`read`, defaulting to the
 * focused element's text). Returns the judgement, or `null` when the sample could not be read.
 */
async function deliverInto(t, sample, { say = PHRASE, file } = {}) {
  const { host } = t;
  const read = sample.read ? () => sample.read() : () => host.focused().value;
  const before = await read();
  if (before === null && sample.expected === 'inserted') {
    t.skip(`${sample.name}：写入`, '该位置不向辅助功能暴露文字，脚本读不回目标');
    return null;
  }
  host.pasteboard.setText(CLIPBOARD_SENTINEL);
  const run = await t.voice({
    say,
    file,
    expectFrontmost: sample.frontmost === false ? undefined : sample.process,
    timeout: 40,
  });
  await sleep(800);
  const after = await read();
  const judged = await judgeDelivery(t, {
    run,
    before: before ?? '',
    after: after ?? '',
    expected: sample.expected,
    clipboardBefore: CLIPBOARD_SENTINEL,
    label: sample.name,
    ...(sample.caret !== undefined ? { caret: sample.caret } : {}),
  });
  t.evidence(`events-${sample.id}.json`, run.events);
  return { run, before, after, ...judged };
}

/**
 * Reads the focused field by selecting all and copying, for fields that Accessibility does not
 * expose. A marker on the pasteboard tells an empty field (nothing copied) from a full one. The
 * pasteboard text is put back and the caret returned to the end, where the delivery goes.
 */
async function copyRead(host) {
  const saved = host.pasteboard.getText();
  const marker = `复制读取标记${Date.now()}`;
  host.pasteboard.setText(marker);
  host.keys.press(KEY_CODE.a, 'lcmd');
  await sleep(200);
  host.keys.press(KEY_CODE.c, 'lcmd');
  await sleep(400);
  const copied = host.pasteboard.getText();
  host.keys.press(124); // right arrow: collapse the selection to its end
  await sleep(200);
  host.pasteboard.setText(saved);
  // Editors that copy the current line when nothing is selected give a bare line break for an
  // empty document.
  return copied === marker || copied.trim() === '' ? '' : copied;
}

/**
 * Whether the Spotlight search panel is on screen. On macOS 27 it is a floating window owned by
 * the Siri process (System Events lists no Spotlight process), so the window list is read.
 */
function spotlightOpen() {
  const script = `ObjC.import('CoreGraphics');
    const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
    String(list.some((w) => /^(Spotlight|Siri)$/.test(w.kCGWindowOwnerName) && w.kCGWindowLayer > 0 && w.kCGWindowBounds.Width > 300));`;
  return (
    spawnSync('osascript', ['-l', 'JavaScript', '-e', script], {
      encoding: 'utf8',
    }).stdout.trim() === 'true'
  );
}

/**
 * Opens a page in a browser and clicks into it; `false` when the browser is absent. `nonce`, when
 * given, is the URL hash the page puts into its title.
 */
async function openPage(host, browser, file, nonce = '') {
  if (!host.apps.installed(browser)) return false;
  // `open` drops the fragment of a file URL; the browser's own open location keeps it.
  const url = `file://${file}${nonce ? `#${nonce}` : ''}`;
  if (!host.apps.running(browser)) {
    // A browser just started restores or opens its own window first; let that settle so the
    // sample page is the tab that ends up in front.
    spawnSync('open', ['-a', browser]);
    await sleep(3000);
  }
  spawnSync('osascript', [
    '-e',
    `tell application "${browser}" to open location ${JSON.stringify(url)}`,
  ]);
  await host.apps.activate(browser);
  await sleep(1500);
  host.apps.clickWindowCenter(browser);
  await sleep(500);
  return true;
}

/** What the sample page opened with `nonce` mirrored into its tab title, in any window. */
function pageValue(browser, nonce) {
  const script =
    browser === 'Safari'
      ? 'tell application "Safari" to get name of every tab of every window'
      : 'tell application "Google Chrome" to get title of every tab of every window';
  const titles = spawnSync('osascript', ['-e', script], { encoding: 'utf8' }).stdout;
  const match = titles.match(new RegExp(`v${nonce}:([^,\\s]*)`, 'u'));
  return match ? decodeURIComponent(match[1]) : null;
}

/** The web positions shared by the Chrome matrix (T18) and the Safari supplement (T15). */
function webPositions(files, browser) {
  const editable = (id, name) => ({
    id: `${browser}-${id}`,
    name: `${browser} ${name}`,
    process: browser,
    expected: 'inserted',
    nonce: null,
    async open(host) {
      this.nonce = `n${Date.now().toString(36)}`;
      return openPage(host, browser, files.editors[id], this.nonce);
    },
    read() {
      return pageValue(browser, this.nonce);
    },
  });
  return [
    editable('input', '普通输入框'),
    editable('textarea', '多行文本框'),
    editable('search', '站内搜索框'),
    editable('rich', '富文本编辑器（本地 contenteditable）'),
    editable('frame', 'iframe 里的编辑器'),
    {
      id: `${browser}-readonly`,
      name: `${browser} 只读网页正文`,
      process: browser,
      expected: 'fallback',
      open: (host) => openPage(host, browser, files.readOnly),
      read: () => '',
    },
  ];
}

/** Runs a list of positions; positions whose application is missing are recorded as not judged. */
async function runPositions(t, positions) {
  const { host } = t;
  for (const position of positions) {
    if (position.missing) {
      t.skip(position.name, position.missing);
      continue;
    }
    try {
      // Before the target opens, so the main window does not take the front from it.
      await ensureHub(host);
      const opened = await position.open(host);
      if (opened === false) {
        t.skip(position.name, '本机未安装该应用');
        continue;
      }
      const result = await deliverInto(t, position);
      if (result && position.after) await position.after(t, result);
    } catch (error) {
      t.check(position.name, false, `脚本执行出错：${error.message}`);
    } finally {
      if (position.close) await position.close(host);
    }
  }
}

/** Positions that need a signed-in third-party account or an application this machine lacks. */
const notJudged = (names, reason) => names.map((name) => ({ name, missing: reason }));

export const CASES = [
  {
    id: 'C5',
    title: 'Command on a read-only selection',
    async run(t) {
      const { host } = t;
      const criteria = [
        '只读网页：原网页不变',
        '只读网页：不误报已写入',
        '只读网页：30 秒后仍能取得完整结果并准确粘贴',
        'PDF：可读取选区按指令改写，原 PDF 不变',
        'PDF：无法读取的选区按无需选区的写作要求处理',
        'PDF：结果可从通知取得',
      ];
      if (typeof host.focused !== 'function') {
        skipAll(t, criteria, '本平台宿主尚未实现 focused()，读不回只读位置');
        return;
      }
      if (process.platform === 'win32') return windowsC5(t, criteria);
      await ensureHub(t.host);
      const files = samples(host);
      // Read-only web page: the page holds nothing but the paragraph, so select-all selects it.
      if (!(await openPage(host, 'Safari', files.rewrite))) {
        skipAll(t, criteria.slice(0, 3), '本机没有 Safari');
      } else {
        const pageText = () =>
          spawnSync('osascript', ['-e', 'tell application "Safari" to get text of document 1'], {
            encoding: 'utf8',
          }).stdout.trim();
        const before = pageText();
        host.keys.press(0, 'lcmd');
        host.pasteboard.setText(CLIPBOARD_SENTINEL);
        const run = await t.voice({
          mode: 'command',
          say: '把选中的内容改写得更简洁',
          expectFrontmost: 'Safari',
          timeout: 45,
        });
        const [entry] = (await t.history(1)).filter(
          (item) => Date.parse(item.createdAt) >= run.startedAt,
        );
        t.check('只读网页：原网页不变', pageText() === before, brief(pageText()));
        t.check(
          '只读网页：不误报已写入',
          run.outcome !== null && run.outcome !== 'inserted',
          `交付判定 ${run.outcome}`,
        );
        await sleep(30_000);
        // The clipboard holds the result after a fallback; pasting it into a fresh document shows
        // whether it is complete and exact.
        await host.editor.open('');
        host.keys.paste();
        await sleep(600);
        const pasted = host.editor.get();
        t.check(
          '只读网页：30 秒后仍能取得完整结果并准确粘贴',
          Boolean(entry?.text) && pasted === entry.text,
          `粘贴 ${brief(pasted)}；历史 ${brief(entry?.text ?? '')}`,
        );
        t.evidence('events-web.json', run.events);
        host.editor.closeAll();
        host.apps.quit('Safari');
      }
      // PDF in Preview: a text selection, then an image page where nothing can be read.
      const pdfs = pdfSamples(host, files);
      if (!pdfs.text || !pdfs.image) {
        skipAll(t, criteria.slice(3), '生成样本 PDF 失败（需要 Chrome 打印与 sips）');
        return;
      }
      const runPdf = async (file, say) => {
        const digest = sha256(file);
        spawnSync('open', ['-a', 'Preview', file]);
        await host.apps.activate('Preview');
        await sleep(1200);
        host.keys.press(0, 'lcmd');
        const run = await t.voice({
          mode: 'command',
          say,
          expectFrontmost: 'Preview',
          timeout: 45,
        });
        const [entry] = (await t.history(1)).filter(
          (item) => Date.parse(item.createdAt) >= run.startedAt,
        );
        const alert = (await host.ui.isOpen('alert.html').catch(() => false))
          ? await host.ui.text('alert.html').catch(() => '')
          : '';
        host.apps.quit('Preview');
        return { run, entry, alert, unchanged: sha256(file) === digest };
      };
      const textual = await runPdf(pdfs.text, '把选中的内容改写得更简洁');
      t.check(
        'PDF：可读取选区按指令改写，原 PDF 不变',
        textual.unchanged &&
          textual.entry?.inputMode === 'command' &&
          Boolean(textual.entry?.text) &&
          textual.run.outcome !== 'inserted',
        `原文件${textual.unchanged ? '未变' : '被改'}；历史 ${brief(textual.entry?.text ?? '')}；交付 ${textual.run.outcome}`,
      );
      const imageOnly = await runPdf(pdfs.image, '写一句邀请同事周末去公园散步的话');
      t.check(
        'PDF：无法读取的选区按无需选区的写作要求处理',
        imageOnly.unchanged &&
          imageOnly.entry?.inputMode === 'command' &&
          Boolean(imageOnly.entry?.text) &&
          imageOnly.run.outcome !== 'inserted',
        `原文件${imageOnly.unchanged ? '未变' : '被改'}；历史 ${brief(imageOnly.entry?.text ?? '')}；交付 ${imageOnly.run.outcome}`,
      );
      t.check(
        'PDF：结果可从通知取得',
        [textual, imageOnly].every(
          (item) => item.entry?.text && item.alert.includes(item.entry.text.slice(0, 6)),
        ),
        `${brief(textual.alert)} / ${brief(imageOnly.alert)}`,
      );
      t.evidence('events-pdf.json', [...textual.run.events, ...imageOnly.run.events]);
    },
  },
  {
    id: 'T8',
    title: 'Delivery into a busy target',
    platforms: ['darwin'],
    async run(t) {
      const { host } = t;
      const missing = ['Microsoft Word', 'Microsoft Excel'].filter(
        (name) => !host.apps.installed(name),
      );
      skipAll(
        t,
        ['Word 大文档加载时完成写入或明确兜底', 'Excel 大量重算时完成写入或明确兜底'],
        missing.length
          ? `本机未安装 ${missing.join('、')}`
          : '繁忙状态的制造（大文档加载、重算）尚未脚本化',
      );
    },
  },
  {
    id: 'T10',
    title: 'Clipboard history tools alongside',
    platforms: ['darwin'],
    async run(t) {
      const { host } = t;
      const running = CLIPBOARD_TOOLS.filter((name) => host.apps.running(name));
      if (running.length === 0) {
        skipAll(
          t,
          ['正常写入并还原剪贴板', '遵守瞬态标记的工具不记录中转正文'],
          `后台没有运行剪贴板历史工具（查过 ${CLIPBOARD_TOOLS.join('、')}）`,
        );
        return;
      }
      t.note('clipboard-tools', running);
      await host.editor.open('');
      await deliverInto(t, {
        id: 'textedit',
        name: '正常写入并还原剪贴板',
        process: host.editorName,
        expected: 'inserted',
        read: () => host.editor.get(),
      });
      t.skip(
        '遵守瞬态标记的工具不记录中转正文',
        `脚本读不到 ${running.join('、')} 的历史记录，须人工查看`,
      );
      host.editor.closeAll();
    },
  },
  {
    id: 'T11',
    title: 'Input method composition alongside',
    platforms: ['darwin'],
    async run(t) {
      const { host } = t;
      await ensureHub(host);
      const original = host.inputSource.get();
      try {
        host.inputSource.select(PINYIN_INPUT);
        for (const [label, compose] of [
          ['中文输入模式', false],
          ['有未上屏拼音组合串', true],
        ]) {
          await host.editor.open('');
          if (compose) {
            host.keys.sequence(
              [...'nihao'].flatMap((letter) => [
                { down: `k${KEY_CODE[letter]}` },
                { up: `k${KEY_CODE[letter]}` },
                { wait: 60 },
              ]),
            );
            await sleep(500);
          }
          const run = await t.voice({ say: PHRASE, expectFrontmost: host.editorName });
          // A composition still open after the delivery is not delivered text: Escape ends it
          // without committing, so what remains is what was really put into the document.
          host.keys.escape();
          await sleep(400);
          const text = host.editor.get();
          const [entry] = (await t.history(1)).filter(
            (item) => Date.parse(item.createdAt) >= run.startedAt,
          );
          t.check(
            `${label}：只交付整理结果，不混入拼音或候选词`,
            Boolean(entry?.text) && text === entry.text && !LATIN.test(text) && HAN.test(text),
            `文档 ${brief(text)}；历史 ${brief(entry?.text ?? '')}`,
          );
          t.evidence(`events-${compose ? 'composing' : 'chinese'}.json`, run.events);
          host.editor.closeAll();
        }
      } finally {
        host.inputSource.select(original);
      }
    },
  },
  {
    id: 'T15',
    title: 'Supplementary applications',
    platforms: ['darwin'],
    async run(t) {
      const { host } = t;
      const files = samples(host);
      const pdfs = pdfSamples(host, files);
      // Safari's address bar reads back through Accessibility, Chrome's (which exposes nothing)
      // through the pasteboard; it is emptied first so the delivery lands in an empty field.
      const addressBar = (browser) => {
        const value =
          browser === 'Safari' ? async () => host.focused().value : () => copyRead(host);
        return {
          id: `${browser}-address`,
          name: `${browser} 地址栏`,
          process: browser,
          expected: 'inserted',
          open: async () => {
            if (!(await openPage(host, browser, files.readOnly))) return false;
            for (let attempt = 0; attempt < 3; attempt += 1) {
              host.keys.press(KEY_CODE.l, 'lcmd');
              await sleep(500);
              host.keys.press(51); // Delete
              await sleep(400);
              if ((await value()) === '') return true;
            }
            throw new Error(`the address bar did not empty: ${brief((await value()) ?? '')}`);
          },
          read: value,
          close: async () => host.keys.escape(),
        };
      };
      await runPositions(t, [
        ...webPositions(files, 'Safari'),
        addressBar('Safari'),
        {
          id: 'Safari-pdf',
          name: 'Safari PDF 正文',
          process: 'Safari',
          expected: 'fallback',
          open: () => (pdfs.text ? openPage(host, 'Safari', pdfs.text) : false),
          read: () => '',
        },
        addressBar('Google Chrome'),
        ...notJudged(['Edge 全部位置'], '本机未安装 Microsoft Edge'),
        ...notJudged(['Firefox 全部位置'], '本机未安装 Firefox'),
        ...notJudged(['Gmail 写信', 'Notion'], '需要登录真实账号，脚本不以用户账号写入第三方服务'),
        ...notJudged(
          ['Claude 桌面版输入框与对话正文'],
          '登录的是用户本人的 Claude 账号，误发送会以用户名义发出，须人工执行',
        ),
      ]);
      host.apps.quit('Safari');
    },
  },
  {
    id: 'T18',
    title: 'macOS application matrix',
    platforms: ['darwin'],
    async run(t) {
      const { host } = t;
      const files = samples(host);
      const pdfs = pdfSamples(host, files);
      const renameDirectory = path.join(files.directory, 'rename');
      const scratch = path.join(renameDirectory, 'rename-sample.txt');
      let renameReads = 0;
      let editorWasRunning = false;
      let xcodeWasRunning = false;
      const xcodeScratch = path.join(files.directory, 'xcode', 'Sample.swift');
      const press = (code, modifier) => host.keys.press(code, ...(modifier ? [modifier] : []));
      let notesBefore = [];
      const noteIds = () =>
        spawnSync('osascript', ['-e', 'tell application "Notes" to get id of every note'], {
          encoding: 'utf8',
        })
          .stdout.trim()
          .split(', ')
          .filter(Boolean);
      const terminalText = () =>
        spawnSync(
          'osascript',
          ['-e', 'tell application "Terminal" to get contents of selected tab of front window'],
          { encoding: 'utf8' },
          // Only the trailing newlines go: the space after the prompt is part of the line.
        ).stdout.replace(/\n+$/u, '');
      const positions = [
        {
          id: 'textedit',
          name: '文本编辑',
          process: host.editorName,
          expected: 'inserted',
          open: () => host.editor.open(''),
          read: () => host.editor.get(),
          close: () => host.editor.closeAll(),
        },
        {
          id: 'notes',
          name: '备忘录',
          process: 'Notes',
          expected: 'inserted',
          open: async () => {
            notesBefore = noteIds();
            await host.apps.activate('Notes');
            press(KEY_CODE.n, 'lcmd');
            await sleep(1000);
          },
          // The note the case created is deleted again; existing notes are never touched.
          close: () => {
            for (const id of noteIds().filter((item) => !notesBefore.includes(item))) {
              spawnSync('osascript', ['-e', `tell application "Notes" to delete note id "${id}"`]);
            }
          },
        },
        {
          id: 'finder-rename',
          name: '访达文件重命名',
          process: 'Finder',
          expected: 'inserted',
          // The rename selects the name without its extension; the caret goes after that name.
          caret: 'rename-sample'.length,
          open: async () => {
            rmSync(renameDirectory, { recursive: true, force: true });
            mkdirSync(renameDirectory, { recursive: true });
            writeFileSync(scratch, '');
            renameReads = 0;
            spawnSync('open', ['-R', scratch]);
            await host.apps.activate('Finder');
            press(KEY_CODE.enter);
            await sleep(600);
            press(124); // right arrow: caret after the selected name
          },
          // The rename field is not exposed to Accessibility: the name before is the file's, and
          // the name after is read from disk once Return has committed the rename.
          read: async () => {
            if (renameReads++ === 0) return path.basename(scratch);
            press(KEY_CODE.enter);
            await sleep(800);
            return readdirSync(renameDirectory).join(' / ');
          },
          close: async () => {
            host.keys.escape();
            await sleep(300);
            rmSync(renameDirectory, { recursive: true, force: true });
          },
        },
        {
          id: 'spotlight',
          name: '聚焦搜索',
          process: 'Spotlight',
          expected: 'inserted',
          // The Spotlight panel takes the keyboard without becoming the frontmost application, so
          // the open step checks the panel itself instead.
          frontmost: false,
          open: async () => {
            press(KEY_CODE.space, 'lcmd');
            for (let attempt = 0; attempt < 10; attempt += 1) {
              await sleep(300);
              if (spotlightOpen()) return;
            }
            throw new Error('the Spotlight panel did not open');
          },
          read: () => copyRead(host),
          close: async () => host.keys.escape(),
        },
        {
          id: 'settings-search',
          name: '系统设置的搜索框',
          process: 'System Settings',
          expected: 'inserted',
          open: async () => {
            await host.apps.activate('System Settings');
            press(KEY_CODE.f, 'lcmd');
            await sleep(600);
          },
          read: () => copyRead(host),
          close: () => host.apps.quit('System Settings'),
        },
        ...notJudged(['信息（只写不发）'], '登录的是用户本人的 Apple ID，误发送会以用户名义发出'),
        ...notJudged(
          [
            'Word 全部位置',
            'Excel 全部位置',
            'PowerPoint 全部位置',
            'Outlook 全部位置',
            'WPS',
            'Pages',
            'Numbers',
          ],
          '本机未安装',
        ),
        ...webPositions(files, 'Google Chrome'),
        {
          id: 'chrome-pdf',
          name: 'Google Chrome PDF 正文',
          process: 'Google Chrome',
          expected: 'fallback',
          open: () => (pdfs.text ? openPage(host, 'Google Chrome', pdfs.text) : false),
          read: () => '',
        },
        ...notJudged(
          [
            'Gmail 写信',
            'Notion 网页',
            '飞书文档网页',
            'Google 文档',
            'ChatGPT',
            'Claude 网页版',
            'Gemini',
          ],
          '需要登录真实账号，脚本不以用户账号写入第三方服务',
        ),
        ...notJudged(
          ['Slack', 'Discord', 'Notion', 'Obsidian', '飞书', '钉钉', '新版 Teams'],
          '未安装或登录的是用户本人账号，误发送会以用户名义发出',
        ),
        ...notJudged(['VS Code 全部位置', 'Cursor 全部位置'], '本机未安装'),
        ...notJudged(
          ['微信', 'QQ', '企业微信', 'Telegram', 'WhatsApp'],
          '未安装或登录的是用户本人账号，「只写不发」一旦失守会以用户名义发出',
        ),
        {
          id: 'sublime',
          name: 'Sublime Text',
          process: 'sublime_text',
          expected: 'inserted',
          missing: host.apps.installed('Sublime Text') ? undefined : '本机未安装',
          open: async () => {
            await host.apps.activate('Sublime Text', 'sublime_text');
            press(KEY_CODE.n, 'lcmd');
            await sleep(700);
          },
          // Sublime Text's editor exposes no text to Accessibility.
          read: () => copyRead(host),
          close: () => host.apps.quit('Sublime Text'),
        },
        {
          id: '010-editor',
          name: '010 Editor',
          process: '010 Editor',
          expected: 'inserted',
          missing: host.apps.installed('010 Editor') ? undefined : '本机未安装',
          open: async () => {
            editorWasRunning = host.apps.running('010 Editor');
            await host.apps.activate('010 Editor');
            press(KEY_CODE.n, 'lcmd');
            await sleep(900);
          },
          read: () => copyRead(host),
          // 010 Editor does not answer AppleScript: the new document is closed without saving, and the
          // application quit only when the case started it.
          close: async () => {
            press(13, 'lcmd'); // Cmd+W
            await sleep(800);
            spawnSync('osascript', [
              '-e',
              'tell application "System Events" to tell process "010 Editor" to click button "Discard" of group 1 of window 1',
            ]);
            await sleep(500);
            if (!editorWasRunning) press(12, 'lcmd'); // Cmd+Q
          },
        },
        ...notJudged(['IntelliJ IDEA 或 PyCharm'], '本机未安装'),
        {
          id: 'xcode',
          name: 'Xcode 源码编辑区',
          process: 'Xcode',
          expected: 'inserted',
          missing: host.apps.installed('Xcode') ? undefined : '本机未安装',
          // A scratch Swift file in the work directory, opened on its own. Xcode saves edits by itself, so the file is deleted after.
          open: async () => {
            xcodeWasRunning = host.apps.running('Xcode');
            mkdirSync(path.dirname(xcodeScratch), { recursive: true });
            writeFileSync(xcodeScratch, '// 验收样本\n');
            spawnSync('open', ['-a', 'Xcode', xcodeScratch]);
            await host.apps.activate('Xcode');
            await sleep(4000);
          },
          // A file opened on its own has the caret at its start, and the source editor exposes
          // its text to Accessibility.
          caret: 0,
          close: async () => {
            press(13, 'lcmd'); // Cmd+W
            await sleep(800);
            if (!xcodeWasRunning) host.apps.quit('Xcode');
            rmSync(xcodeScratch, { force: true });
          },
        },
        {
          id: 'terminal',
          name: '终端',
          process: 'Terminal',
          expected: 'inserted',
          open: async () => {
            spawnSync('osascript', ['-e', 'tell application "Terminal" to do script ""']);
            await host.apps.activate('Terminal');
            await sleep(1200);
          },
          read: terminalText,
          // Not executed: the shell must not have answered the text as a command.
          after: (t2, result) => {
            t2.check(
              '终端：不执行',
              !/command not found|未找到命令/u.test(result.after ?? ''),
              brief((result.after ?? '').split('\n').slice(-2).join(' / ')),
            );
          },
          close: async () => {
            press(32, 'lctrl'); // Ctrl+U clears the prompt line
            spawnSync('osascript', [
              '-e',
              'tell application "Terminal" to close front window saving no',
            ]);
          },
        },
        ...notJudged(['iTerm2'], '本机未安装'),
        ...notJudged(['Parallels 等虚拟机窗口'], '本机没有虚拟机'),
      ];
      await runPositions(t, positions);
      // Paragraphs: two paragraphs said into two representative writable positions (a web
      // textarea and a code editor); the text must arrive once with its paragraph break.
      const paragraphCases = positions.filter(
        (position) =>
          !position.missing && ['Google Chrome-textarea', 'sublime'].includes(position.id),
      );
      const paragraphResults = [];
      for (const position of paragraphCases) {
        try {
          await ensureHub(host);
          if ((await position.open(host)) === false) continue;
          const result = await deliverInto(
            t,
            { ...position, id: `${position.id}-paragraphs`, name: `${position.name}（两段）` },
            { say: '今天先同步项目进度。另起一段。明天再讨论发布计划。' },
          );
          if (!result) continue;
          const [entry] = (await t.history(1)).filter(
            (item) => Date.parse(item.createdAt) >= result.run.startedAt,
          );
          const added = (result.after ?? '').slice((result.before ?? '').length);
          paragraphResults.push({
            name: position.name,
            ok:
              Boolean(entry?.text) &&
              added === entry.text &&
              added.split('\n').filter((line) => line.trim()).length >= 2,
            detail: `${position.name}：${brief(added.replaceAll('\n', '⏎'))}`,
          });
        } catch (error) {
          paragraphResults.push({
            name: position.name,
            ok: false,
            detail: `${position.name}：脚本执行出错：${error.message}`,
          });
        } finally {
          if (position.close) await position.close(host);
        }
      }
      if (paragraphResults.length === 0) {
        t.skip('多段内容保留段落与空行', '两个代表位置（Chrome 多行文本框、Sublime Text）都不可用');
      } else {
        t.check(
          '多段内容保留段落与空行',
          paragraphResults.every((item) => item.ok),
          paragraphResults.map((item) => item.detail).join('；'),
        );
      }
      host.apps.quit('Google Chrome');
      t.skip('聊天不发送', '聊天位置均未执行（见上）');
    },
  },
  {
    id: 'T19',
    title: 'Common applications in Chinese and English',
    async run(t) {
      const { host } = t;
      if (process.platform === 'win32') return windowsT19(t);
      const english = host.speech.render('hello world', { voice: 'Samantha' }).file;
      if (!host.apps.installed('Cursor')) {
        t.skip('Cursor 代码编辑区：中文「你好」', '本机未安装 Cursor');
        t.skip('Cursor 代码编辑区：英文「hello world」', '本机未安装 Cursor');
      } else {
        for (const [label, options] of [
          ['中文「你好」', { say: '你好' }],
          ['英文「hello world」', { file: english }],
        ]) {
          await host.apps.activate('Cursor');
          host.keys.press(45, 'lcmd');
          await sleep(900);
          await deliverInto(
            t,
            {
              id: `cursor-${label}`,
              name: `Cursor 代码编辑区：${label}`,
              process: 'Cursor',
              expected: 'inserted',
            },
            options,
          );
        }
        host.apps.quit('Cursor');
      }
      t.skip('Safari 飞书文档正文：中文「你好」', '需要已授权的飞书测试账号，本机未准备');
      t.skip('Safari 飞书文档正文：英文「hello world」', '需要已授权的飞书测试账号，本机未准备');
    },
  },
  {
    id: 'H6',
    title: 'Dictionary sync recovers after a failure',
    async run(t) {
      const { host } = t;
      const criteria = [
        '同步失败时 A 的原有词典与本地修改仍可使用',
        '同步失败不额外提示',
        '恢复后服务端与 A 收敛，离线修改保留',
      ];
      const account = (await call(host, 'window.pressay.auth.getState()'))?.user?.email;
      if (!account) throw new Error('the candidate is not signed in');
      const other = await openDevSession({
        appRoot: host.options.appRoot,
        backendPort: host.options.backendPort,
        email: account,
      });
      const word = `验收同步${Date.now().toString(36)}`;
      try {
        const before = await dictionaryWords(host);
        // An alert already showing (for example the startup delivery check) is not this case's.
        const earlier = await call(host, 'window.pressay.alerts.get()').catch(() => null);
        await t.network.set('refuse');
        await call(host, `window.pressay.dictionary.add(${JSON.stringify(word)})`);
        await sleep(3000);
        const offline = await dictionaryWords(host);
        t.check(
          criteria[0],
          offline.includes(word) && before.every((item) => offline.includes(item)),
          `A 现有 ${offline.length} 条，离线新增${offline.includes(word) ? '在' : '不在'}`,
        );
        const alert = await call(host, 'window.pressay.alerts.get()').catch(() => null);
        const fresh = alert && alert.id !== earlier?.id ? alert : null;
        t.check(
          criteria[1],
          !fresh,
          fresh
            ? `出现提示 ${fresh.id}`
            : earlier
              ? `无新提示（开始前已有 ${earlier.id}）`
              : '无提示',
        );
        await t.network.set('pass');
        // The candidate syncs on main-window focus at most once a minute; leave the window for
        // longer than that so the return below counts as a fresh focus.
        await host.editor.open('');
        await sleep(62_000);
        await call(host, 'window.pressay.windows.openHub("/dictionary")');
        // Windows refuses a background process the foreground; bring the hub forward explicitly.
        if (process.platform === 'win32') await host.apps.activate('electron').catch(() => {});
        const focused = host.frontmost?.() ?? null;
        let server = [];
        for (let attempt = 0; attempt < 15; attempt += 1) {
          await sleep(2000);
          server = await other.words();
          if (server.includes(word)) break;
        }
        const local = await dictionaryWords(host);
        if (!server.includes(word) && focused && !/electron|pressay/iu.test(focused)) {
          t.skip(criteria[2], `主窗口没拿到焦点（最前是 ${focused}），触发不了恢复后的同步`);
        } else
          t.check(
            criteria[2],
            server.includes(word) && sameSet(server, local),
            `服务端 ${server.length} 条、A ${local.length} 条，离线新增${server.includes(word) ? '已' : '未'}到服务端`,
          );
        t.skip('设备 B 的界面收敛', '另一台设备以接口会话代表，只判服务端；B 端界面由移动端 H6 判');
      } finally {
        await t.network.set('pass');
        const entry = (await call(host, 'window.pressay.dictionary.list()')).find(
          (item) => item.word === word && !item.deletedAt,
        );
        if (entry)
          await call(host, `window.pressay.dictionary.remove(${JSON.stringify(entry.id)})`);
        await other.close();
      }
    },
  },
  {
    id: 'L3',
    title: 'Account language sync and local override',
    async run(t) {
      const { host } = t;
      const account = (await call(host, 'window.pressay.auth.getState()'))?.user?.email;
      if (!account) throw new Error('the candidate is not signed in');
      const other = await openDevSession({
        appRoot: host.options.appRoot,
        backendPort: host.options.backendPort,
        email: account,
      });
      const original = await settings(host);
      const originalAccount = (await other.preferences()).locale;
      const reload = async () => {
        await host.relaunch();
        await sleep(2000);
        return settings(host);
      };
      try {
        // 1. Another device chose a language; this device has no local override.
        await updateSettings(host, { device: { localeOverride: null } });
        const chosen = original.locale === 'zh-TW' ? 'en-US' : 'zh-TW';
        await other.setPreferences({ locale: chosen });
        const adopted = await reload();
        t.check(
          '无本机覆盖时采用账户语言',
          adopted.locale === chosen && adopted.device.localeOverride === null,
          `界面 ${adopted.locale}，账户 ${adopted.preferences.locale}`,
        );
        t.skip('移动端主 App 与常驻键盘显示一致', '桌面端无常驻键盘，由移动端 L3 判');
        // 2. Explicit choice here, then back to following the system.
        const explicit = chosen === 'en-US' ? 'zh-CN' : 'en-US';
        await updateSettings(host, {
          device: { localeOverride: explicit },
          preferences: { locale: explicit },
        });
        const now = await settings(host);
        await sleep(2000);
        const synced = (await other.preferences()).locale;
        t.check(
          '显式选择立即生效并同步到账户',
          now.locale === explicit && synced === explicit,
          `界面 ${now.locale}，账户 ${synced}`,
        );
        await updateSettings(host, { device: { localeOverride: null } });
        const following = await settings(host);
        const accountAfter = (await other.preferences()).locale;
        t.check(
          '切回跟随系统只清除本机覆盖，继续采用账户语言',
          following.device.localeOverride === null &&
            accountAfter === explicit &&
            following.locale === explicit,
          `界面 ${following.locale}，账户 ${accountAfter}`,
        );
        // 3. No account language and no local override: the normalised system language.
        await other.setPreferences({ locale: null });
        const plain = await reload();
        t.check(
          '账户无显式语言且无本机覆盖时采用归一化系统语言',
          plain.locale === plain.systemLocale,
          `界面 ${plain.locale}，系统 ${plain.systemLocale}`,
        );
      } finally {
        await other.setPreferences({ locale: originalAccount }).catch(() => {});
        await updateSettings(host, {
          device: { localeOverride: original.device.localeOverride },
        }).catch(() => {});
        await other.close();
        await host.relaunch();
      }
    },
  },
  {
    id: 'I5',
    title: 'Update check and version order',
    async run(t) {
      const { host } = t;
      const update = await call(host, 'window.pressay.updates.check()').catch((error) => ({
        status: 'error',
        message: error.message,
      }));
      t.note('update-check', update);
      const devIdentity = /不检查正式版更新/u.test(update?.message ?? '');
      const updaterReason = devIdentity
        ? '开发版运行身份不检查正式版更新（updates.check 返回「当前运行身份不检查正式版更新」），须用打包候选判'
        : `更新检查返回 ${update?.status}`;
      t.skip('手动检查显示真实候选版本，10 秒内确认无更新', updaterReason);
      t.skip('建议升级静默下载、关闭重启提醒后手动检查可继续安装', updaterReason);
      const container = host.options.dbContainer;
      if (!container) {
        skipAll(
          t,
          ['建议升级提醒关闭后不重复', '停止支持阻断业务但保留更新能力，不登出不删数据'],
          '未给 --db-container，脚本改不了开发库的版本策略',
        );
        return;
      }
      const kind = process.platform === 'darwin' ? 'pressay-macos' : 'pressay-windows';
      const [minimum, recommended] = devSql(
        container,
        `select minimum_version||'|'||recommended_version from client_version_policies where kind='${kind}'`,
      ).split('|');
      const policy = (min, rec) =>
        devSql(
          container,
          `update client_version_policies set minimum_version='${min}', recommended_version='${rec}' where kind='${kind}'`,
        );
      const admission = () => call(host, 'window.pressay.admission.get()');
      try {
        // The admission check runs after launch; wait for it instead of reading the cached state.
        const settled = async (status) => {
          let state = await admission();
          for (let wait = 0; wait < 15 && state?.policy?.status !== status; wait += 1) {
            await sleep(1000);
            state = await admission();
          }
          return state;
        };
        policy(minimum, '99.0.0');
        await host.relaunch();
        await sleep(2500);
        const deprecated = await settled('deprecated');
        await call(host, 'window.pressay.admission.dismissRecommended()');
        await host.relaunch();
        await sleep(2500);
        const afterDismiss = await admission();
        if (devIdentity && deprecated.policy.status === 'supported') {
          // The development identity never runs the update check, and only that check (or a
          // rejected business request) reads the policy; a recommendation never reaches it.
          t.skip(
            '建议升级提醒关闭后不重复',
            '开发版运行身份不跑更新检查，只有业务请求被拒时才读策略，读不到建议升级；须用打包候选判',
          );
        } else
          t.check(
            '建议升级提醒关闭后不重复',
            deprecated.policy.status === 'deprecated' && afterDismiss.dismissedVersion !== null,
            `策略 ${deprecated.policy.status}，重开后已关闭版本 ${afterDismiss.dismissedVersion}`,
          );
        t.note('dismiss-window', '24 小时窗口按重开后仍记得关闭判，未等满 24 小时');
        const historyBefore = (await t.history(200)).length;
        policy('99.0.0', '99.0.0');
        await host.relaunch();
        await sleep(2500);
        const blocked = await settled('unsupported');
        await host.editor.open('');
        const run = await t.voice({
          say: PHRASE,
          expectFrontmost: host.editorName,
          expectStart: false,
          timeout: 15,
        });
        const auth = await call(host, 'window.pressay.auth.getState()');
        const historyAfter = (await t.history(200)).length;
        const updates = await call(host, 'window.pressay.updates.get()').catch(() => null);
        t.check(
          '停止支持阻断业务但保留更新能力，不登出不删数据',
          blocked.policy.status === 'unsupported' &&
            run.outcome !== 'inserted' &&
            host.editor.get() === '' &&
            auth?.signedIn === true &&
            historyAfter >= historyBefore &&
            updates !== null,
          `策略 ${blocked.policy.status}，口述 ${run.outcome ?? run.terminal ?? '未开始'}，登录 ${auth?.signedIn}，历史 ${historyBefore}→${historyAfter}`,
        );
        host.editor.closeAll();
      } finally {
        policy(minimum, recommended);
        // Once blocked, the development identity never checks the policy again (no updater), so
        // the cached verdict would block every later case; drop the development profile's cache.
        await host.quit();
        await sleep(1500);
        rmSync(devPolicyCache(), { force: true });
        await host.relaunch();
      }
    },
  },
  {
    id: 'I6',
    title: 'DMG installation and permission boundary',
    platforms: ['darwin'],
    async run(t) {
      const { host } = t;
      const dmg = host.options.dmg;
      if (!dmg || !existsSync(dmg)) {
        skipAll(
          t,
          ['从 DMG 直接运行通过签名与公证校验', '移入应用程序目录后从正确位置启动、只有未登录功能'],
          '未提供候选 DMG（--dmg）；开发候选没有签名公证的安装包',
        );
        return;
      }
      const assess = spawnSync(
        'spctl',
        ['-a', '-vv', '-t', 'open', '--context', 'context:primary-signature', dmg],
        {
          encoding: 'utf8',
        },
      );
      const staple = spawnSync('xcrun', ['stapler', 'validate', dmg], { encoding: 'utf8' });
      t.check(
        '从 DMG 直接运行通过签名与公证校验',
        assess.status === 0 && staple.status === 0,
        brief(`${assess.stderr} ${staple.stdout}`, 200),
      );
      t.skip(
        '移入应用程序目录后从正确位置启动、只有未登录功能',
        '会覆盖本机正式版 Pressay，须在没有正式版数据的测试机上执行',
      );
    },
  },
  {
    id: 'I7',
    title: 'In-place upgrade over the release version',
    platforms: ['darwin'],
    async run(t) {
      skipAll(
        t,
        [
          '覆盖安装后版本正确、登录与引导保留，历史词典快捷键不变，口述改写可用',
          '升级后无需重新授权，系统列表各只有一个 Pressay',
        ],
        '需要签名的候选安装包与可覆盖的现网版；本机的现网版是用户本人在用的 Pressay，不在验收中覆盖',
      );
    },
  },
];
