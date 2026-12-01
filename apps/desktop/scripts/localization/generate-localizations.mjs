import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { zhCNSemanticCopy } from './semantic-catalog.mjs';
import { collectUiChinese } from './ui-strings.mjs';

const root = path.resolve('src');
const output = path.join(import.meta.dirname, 'generated-localizations.json');
const runtimeOutput = path.resolve('src/shared/runtime-localizations.json');
const existingRaw = (() => {
  try {
    return JSON.parse(readFileSync(output, 'utf8'));
  } catch {
    return {};
  }
})();
// v1 uses stable key as the main index; compatible with reading files that were indexed in the simplified Chinese original during the migration period.
// However, this structure should be eliminated when writing back to avoid the original text continuing to assume the responsibilities of the business key.
const existing = existingRaw.messages
  ? Object.fromEntries(
      Object.entries(existingRaw.messages).map(([key, row]) => [
        row.source,
        {
          key,
          en: row.en,
          zhTW: row.zhTW,
          provenance: row.provenance ?? 'machine',
          ...(row.reviewed === true ? { reviewed: true } : {}),
        },
      ]),
    )
  : existingRaw;

// Historical hardcoding is only used for migration of the source. The entries here are planned content sources that are maintained individually, not the source code.
// "Approved Key List": Only entries that include both en/zhTW are considered from curated sources.
// A draft written in only one language is still considered a machine candidate and cannot be used in runtime or as a released product.
const curation = {
  首次设置进度: { en: 'Getting started', zhTW: '首次設定進度' },
  示例: { en: 'Example', zhTW: '範例' },
  '明天下午四点开会，资料我晚点发。': {
    en: 'The meeting is tomorrow at 4 pm. I’ll send the materials later.',
    zhTW: '明天下午四點開會，資料我晚點傳。',
  },
  '在任何应用里，用说的代替打字。': {
    en: 'Speak instead of typing, in any app.',
    zhTW: '在任何 App 裡，用說的代替打字。',
  },
  '已登录 Pressay': { en: 'Signed in to Pressay', zhTW: '已登入 Pressay' },
  继续设置: { en: 'Continue setup', zhTW: '繼續設定' },
  六位验证码: { en: 'Six-digit code', zhTW: '六位驗證碼' },
  新词: { en: 'New word', zhTW: '新詞' },
  今天用过: { en: 'Used today', zhTW: '今天用過' },
  昨天用过: { en: 'Used yesterday', zhTW: '昨天用過' },
  很久没用了: { en: 'Not used in a while', zhTW: '很久沒用了' },
  取消置顶: { en: 'Unpin', zhTW: '取消置頂' },
  置顶: { en: 'Pin', zhTW: '置頂' },
  首页: { en: 'Home' },
  版本说明: { en: 'Release Notes', zhTW: '版本說明' },
  永远: { en: 'Forever' },
  失败: { en: 'Failed' },
  关于: { en: 'About' },
  开始: { en: 'Start' },
  套餐: { en: 'Plan' },
  退出登录: { en: 'Sign out', zhTW: '登出' },
  'Pressay 设置': { en: 'Pressay Settings' },
  键盘快捷键: { en: 'Keyboard shortcut' },
  语言: { en: 'Language' },
  界面语言: { en: 'Interface language' },
  常用口述语言: { en: 'Dictation languages', zhTW: '常用口述語言' },
  麦克风: { en: 'Microphone' },
  交互声音: { en: 'Sound effects', zhTW: '互動聲音' },
  应用行为: { en: 'App behavior' },
  登录时启动应用: { en: 'Launch at login' },
  '在 Dock 中显示应用': { en: 'Show in Dock' },
  推荐: { en: 'Recommended' },
  体验一下: { en: 'Try it' },
  蓝牙麦克风: { en: 'Bluetooth microphone' },
  外接麦克风: { en: 'External microphone' },
  内置: { en: 'Built-in' },
  未知设备: { en: 'Unknown device' },
  // New copy after deletion in the editing area.
};

// The second batch of planning revisions covers low-frequency settings, errors, and bootstrapping paths. The product context is explicitly retained here.
// Do not translate "log out" into "exit application", nor degrade Taiwanese terms into mechanical transliteration.
Object.assign(curation, {
  '正在保存…': { en: 'Saving…', zhTW: '正在儲存…' },
  免费版: { en: 'Free', zhTW: '免費方案' },
  专业版: { en: 'Pro', zhTW: 'Pro 方案' },
  套餐: { en: 'Plan', zhTW: '方案' },
  '这会删除账户、全部会话与服务端用量记录，同时清空这台电脑上的历史和词典。此操作无法撤销。': {
    en: 'This deletes your account, all sessions, and server usage records, then clears history and your dictionary on this computer. This cannot be undone.',
    zhTW: '這會刪除你的帳戶、所有工作階段與伺服器用量紀錄，並清除這台電腦上的歷史紀錄和詞典。此操作無法復原。',
  },
  '要退出 Pressay 吗？': { en: 'Sign out of Pressay?', zhTW: '要登出 Pressay 嗎？' },
  '你可以随时重新登录。': {
    en: 'You can sign in again at any time.',
    zhTW: '你可以隨時重新登入。',
  },
  '已是最新版本。': { en: 'You’re up to date.', zhTW: '已是最新版本。' },
  '到「设置 → 隐私和安全性 → 麦克风」里打开，然后回到这里。': {
    en: 'Enable it in Settings → Privacy & Security → Microphone, then return here.',
    zhTW: '請前往「設定 → 隱私權與安全性 → 麥克風」開啟權限，再回到這裡。',
  },
  '到「系统设置 → 隐私与安全性 → 麦克风」里打开，然后回到这里。': {
    en: 'Enable it in System Settings → Privacy & Security → Microphone, then return here.',
    zhTW: '請前往「系統設定 → 隱私權與安全性 → 麥克風」開啟權限，再回到這裡。',
  },
  '选中哪个就试听哪个。指示条不动，就换下一个试试。': {
    en: 'Select a microphone to test it. If the level meter doesn’t move, try another.',
    zhTW: '選擇麥克風即可試聽；若音量指示沒有變化，請改試另一支。',
  },
  应用行为: { en: 'App behavior', zhTW: 'App 行為' },
  登录时启动应用: { en: 'Launch at login', zhTW: '登入時啟動 App' },
  '在 Dock 中显示应用': { en: 'Show in Dock', zhTW: '在 Dock 中顯示 App' },
});

Object.assign(curation, {});

// Reorganize into four sections: Account, Settings, About, and Help. Privacy is placed at the end of Settings.
Object.assign(curation, {
  隐私: { en: 'Privacy', zhTW: '隱私' },
  语音识别服务: { en: 'Speech recognition service', zhTW: '語音辨識服務' },
  '第三方服务的隐私政策：': {
    en: 'Third-party privacy policies: ',
    zhTW: '第三方服務的隱私權政策：',
  },
  使用引导: { en: 'Setup guide', zhTW: '使用引導' },
  电子邮件: { en: 'Email', zhTW: '電子郵件' },
  危险区域: { en: 'Danger zone', zhTW: '危險區域' },
});

// Remove account double confirmation.
Object.assign(curation, {
  输入验证码: { en: 'Enter the verification code', zhTW: '輸入驗證碼' },
  账户邮箱: { en: 'Account email', zhTW: '帳戶電子郵件' },
  发送验证码: { en: 'Send code', zhTW: '傳送驗證碼' },
});

/*
 * The collection scope and verifier share the same criterion (./localization/ui-strings.mjs).
 *
 * Previously, all Chinese literals in the src directory were scanned. Devlogs, assertions, and transport layer diagnostics have been included together.
 * "Verified 484 items" contains dozens of items that will never appear on any interface, hence the numbers are represented as placeholders.
 * And we didn't receive any sentence-level omissions with interpolation copy at all.
 */
Object.assign(curation, {
  未登录: {
    en: 'Not signed in',
    zhTW: '未登入',
  },
});

const excluded = [
  path.join(root, 'main/runtime/input-coordinators/development.ts'),
  path.join(root, 'shared/i18n.ts'),
  path.join(root, 'main/api/api-client.ts'),
];
const { literals, templates } = collectUiChinese(root, excluded);
if (templates.length) {
  throw new Error(
    `带中文的模板字符串必须改成 t(locale, key, values)，不能进迁移表：\n${templates
      .map((item) => `${item.file}:${String(item.line)}  ${item.text}`)
      .join('\n')}`,
  );
}

// The simplified Chinese text with semantic keys that already exist will no longer be added to the migration table: If the same sentence has two translations, only one will be updated, and the other remains unchanged.
const semantic = zhCNSemanticCopy(path.join(root, 'shared/i18n.ts'));
const rows = [...literals.entries()].filter(([source]) => !semantic.has(source));
const covered = new Set(rows.map(([source]) => source));
// The translation for "curation" is "curating", which means "deleting the implementation and forgetting the description". Next time someone changes this sentence, they should remember to delete the description as well.
// It will be modified on a record that doesn’t work at all. It belongs to the same category as stale migration entries; they are processed together.
const orphanCuration = Object.keys(curation).filter((source) => !covered.has(source));
if (orphanCuration.length) {
  throw new Error(`curation 里有没人用的译文，请删掉：\n${orphanCuration.join('\n')}`);
}

const missing = [];
for (const [source, file] of rows) {
  // Key is recalculated every time at **the current** file position: If the old key is used, the file will be renamed.
  // `legacy.<old-path>.<hash>` will always point to a non-existent file, and those who search for it will only end up looking in vain.
  const key = `legacy.${file.replace(/\.(?:ts|tsx)$/u, '').replaceAll(path.sep, '.')}.${createHash(
    'sha1',
  )
    .update(source)
    .digest('hex')
    .slice(0, 10)}`;
  const curated = curation[source];
  const completeCuration =
    typeof curated?.en === 'string' &&
    curated.en.trim() &&
    typeof curated?.zhTW === 'string' &&
    curated.zhTW.trim();
  const existingRow = existing[source];
  existing[source] = {
    ...existingRow,
    ...curated,
    key,
    provenance: completeCuration ? 'curated' : 'machine',
    // The incomplete curation is just a monolingual draft during the migration period, and it cannot erase the completed item-by-item review.
    // The reviewed tag is no longer required only when the software is fully bilingual and directly upgraded to curated status.
    reviewed: !completeCuration && existingRow?.reviewed === true ? true : undefined,
  };
  if (!existing[source].en?.trim() || !existing[source].zhTW?.trim()) missing.push(source);
}
if (missing.length) {
  throw new Error(`新增迁移文案必须在 curation 中提供完整的 en 与 zhTW：\n${missing.join('\n')}`);
}
const messages = Object.fromEntries(
  rows.map(([source]) => {
    const row = existing[source];
    return [
      row.key,
      {
        source,
        en: row.en,
        zhTW: row.zhTW,
        provenance: row.provenance,
        ...(row.reviewed === true ? { reviewed: true } : {}),
      },
    ];
  }),
);
const runtimeMessages = Object.fromEntries(
  Object.entries(messages).filter(
    ([, row]) => row.provenance === 'curated' || row.reviewed === true,
  ),
);
writeFileSync(output, `${JSON.stringify({ version: 2, messages }, null, 2)}\n`);
writeFileSync(
  runtimeOutput,
  `${JSON.stringify({ version: 2, messages: runtimeMessages }, null, 2)}\n`,
);
process.stdout.write(
  `\nGenerated ${String(rows.length)} desktop candidates; ${String(Object.keys(runtimeMessages).length)} are shippable.\n`,
);
