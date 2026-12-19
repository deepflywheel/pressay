import { expectSourceToContain } from '../../../../tests/support/source-matching';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { t } from '../../src/shared/i18n.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = (relativePath: string): string =>
  readFileSync(path.join(appRoot, relativePath), 'utf8');

describe('桌面产品语义', () => {
  it('登录口号拼接后与首页英文标题完全一致', () => {
    expect(t('en-US', 'onboarding.tagline_first') + t('en-US', 'onboarding.tagline_second')).toBe(
      'Press, say, don’t type',
    );
    expect(t('en-US', 'home.title')).toBe('Press, say, don’t type');
  });
  it('托盘只放动作与事实行，不放假装成菜单项的快捷键教学', () => {
    const tray = source('src/main/shell/tray.ts');
    const localization = source('src/shared/i18n.ts');
    // The oral mode is triggered by shortcut keys, while teaching returns to the main interface and guidance; the grayed-out "Oral Mode Fn" looks like a malfunctioning button.
    expect(tray).not.toContain('tray.dictate');
    expect(localization).not.toContain('tray.dictate');
    expect(tray).not.toContain('提问');
    expect(tray).not.toContain('翻译');
    // Email line retired, only version number remains; check that update items are not repeated.
    expect(tray).toContain("t(locale, 'tray.version'");
    expect(tray).not.toContain('user?.email');
    expect(localization).not.toContain('update.current');
    // Microphone selection is the only high-frequency management action in the tray, grouped with the setting.
    expect(tray).toContain("t(locale, 'tray.microphone')");
    expect(tray).toContain('listAudioInputs()');
  });

  it('登录卡只展示账号任务，引导介绍直写', () => {
    const login =
      source('src/renderer/shared/sign-in.tsx') +
      source('src/renderer/shared/onboarding-shell.tsx');

    expect(login).not.toContain("t('onboarding.tagline_first')");
    expect(login).not.toContain('编辑区');
    expect(login).toContain('在任何应用里，用说的代替打字');
    // Email verification within the app, third-party authorization still via system browser.
    expect(login).toContain('requestLoginCode(address)');
    expect(login).toContain('startBrowserLogin(provider)');
    expect(login).toContain("t('auth.consent')");
    expect(login).toContain("t('legal.privacy')");
    expect(login).not.toContain("t('auth.waiting')");
    expect(login).not.toContain("t('auth.cancel')");
    expect(login).not.toContain('不需要注册');
    expect(login).not.toContain('读取目标输入框');
    expect(login).not.toContain('按你所在的应用');
  });

  it('权限引导只申请辅助功能与麦克风，并解释语音快捷键和写入边界', () => {
    const permissions = source('src/renderer/onboarding/permissions-step.tsx');
    // Permission page copy focuses on semantic keys: only the permission entries in the Chinese directory are considered.
    const copy = source('src/shared/i18n.ts')
      .match(/'onboarding\.(?:accessibility|microphone|permission)[^']*':\s*'[^']*'/gu)!
      .join('\n');
    // Change "do not read other text" to "write and briefly read that box".
    expect(copy).toContain('写入后短暂读取那一框');
    // Three methods of reading are indispensable: selection, oral testimony, and writing after learning words.
    expect(copy).toContain('口述时可读取当前窗口、网页与输入框文字辅助整理');
    expect(copy).toContain(
      '用于三件事：监听语音快捷键；你选中再点按时读一次选区；把整理好的文字写进输入框',
    );
    expect(copy).toContain('不记录其它按键');
    expect(copy).toContain('允许 Pressay 将文字写进输入框');
    expect(copy).toContain('允许 Pressay 使用麦克风');
    expect(permissions).toContain("openSettings('accessibility')");
    expect(permissions).toContain("openSettings('microphone')");
    expect(permissions).not.toContain('inputMonitoring');
    expect(permissions).not.toContain('input-monitoring');
    expect(copy).not.toContain('任何输入框');
    expect(copy).not.toContain('读取你选中的文字');
    expect(copy).not.toContain('语音与上下文');
  });

  it('账户可在应用内删除：按会话复验身份再明确确认，失败时明确保留数据', () => {
    const account = source('src/renderer/hub/settings/account-pane.tsx');
    const dialog = source('src/renderer/hub/settings/delete-account-dialog.tsx');
    const ipc = source('src/main/ipc/account.ts');

    expectSourceToContain(account, '<DeleteAccountDialog accountEmail={auth.user.email}');
    expectSourceToContain(dialog, 'proof ? copy.confirm');
    expectSourceToContain(dialog, 'deletionChoices(options, other)');
    // Verification and irreversible confirmation are separate actions.
    expectSourceToContain(dialog, 'isDisabled={busy || (!proof && code.length !== 6)}');
    expectSourceToContain(dialog, 'isPending={busy}');
    // HeroUI Modal of md size, no longer fills the entire window.
    expect(dialog).toMatch(/<Modal\s+open\s+testId="delete-account-dialog"\s+size="md"/u);
    expect(dialog).not.toMatch(/FullWindowModal|size="full"|w-\[336px\]/u);
    expectSourceToContain(dialog, 'bridge().auth.requestDeletionCode()');
    expectSourceToContain(dialog, 'bridge().auth.deleteAccount(proof)');
    // Use 6 columns, 3+3 format of HeroUI InputOTP for verification code, instead of using a single text box with spaced-out characters to simulate the product behavior.
    expectSourceToContain(dialog, '<InputOTP');
    expect(dialog.match(/<InputOTP\.Slot index=\{\d\} \/>/gu)).toHaveLength(6);
    expect(dialog.match(/<InputOTP\.Group>/gu)).toHaveLength(2);
    expect(dialog).not.toContain('tracking-[14px]');
    // The challenge token is only handled in the main process; the renderer does not intervene.
    expect(dialog).not.toContain('challengeToken');
    // Exit login is a footer action, not a setting line; deleting an account is a separate dangerous action, and exit login is at the very bottom of the page below it.
    expect(account).not.toContain('<SettingRow title="退出登录"');
    expect(account.indexOf('<SettingSection title="危险区域">')).toBeLessThan(
      account.indexOf('title="删除账户"'),
    );
    expect(account.indexOf('title="删除账户"')).toBeLessThan(
      account.indexOf('mt-auto flex justify-end'),
    );
    expect(account).toContain('tone="danger"');
    expect(account).not.toContain('mt-auto border-t');
    // Only after server confirmation can registration and deletion be performed. Before executing cleanup, unbind the target account first.
    const auth = source('src/main/account/auth-store.ts');
    const deleteAccount = auth.slice(auth.indexOf('async deleteAccount('));
    const rejectBeforeDeletion = deleteAccount.indexOf('if (!result.ok) {');
    const confirmRequestedOwner = deleteAccount.indexOf(
      'this.confirmAccountDeletion(session.userId)',
    );
    const markRequestedOwner = deleteAccount.indexOf('this.markLocalDeletion(userId)');
    const retry = deleteAccount.indexOf('this.retryLocalCleanup()');
    const cleanup = auth.slice(auth.indexOf('retryLocalCleanup():'));

    expect(rejectBeforeDeletion).toBeGreaterThanOrEqual(0);
    expect(rejectBeforeDeletion).toBeLessThan(confirmRequestedOwner);
    expect(confirmRequestedOwner).toBeLessThan(markRequestedOwner);
    expect(deleteAccount).toMatch(
      /private confirmAccountDeletion\(userId: string\): void \{\s+this\.pendingLocalDeletions\.add\(userId\);\s+this\.markLocalDeletion\(userId\);/u,
    );
    expect(markRequestedOwner).toBeLessThan(retry);
    expect(cleanup).toMatch(
      /this\.signOutLocally\('deleted'\);\s+try \{\s+this\.clearDeletedSession\(ownerId\);\s+localData\.deleteOwner\(ownerId\);/u,
    );
    expect(ipc).not.toContain('historyStore.clear()');
    expect(ipc).not.toContain('dictionaryStore.clear()');
  });

  it('桌面引导没有独立套餐页或结束页，收尾不要求额外练习', () => {
    const steps = source('src/renderer/onboarding/steps.ts');
    const pages = source('src/renderer/onboarding/step-pages.tsx');
    const practice = source('src/renderer/onboarding/practice-step.tsx');
    const practiceHost = source('src/renderer/onboarding/practice-host.tsx');

    // Questionnaire answers are recorded in the account questionnaire. They are no longer "asked but not used"; only the package page is kept here.
    expect(steps).not.toContain("key: 'pricing'");
    expect(pages).not.toContain('/ 月');
    expect(pages).not.toContain('60 种语言');
    // The industry questionnaire is the last page, and the end page of the entire window number has been removed.
    expect(pages).not.toContain('data-testid="onboarding-complete"');
    expect(pages).not.toContain('PracticeStep');
    expect(pages).not.toContain('setPracticeActive');
    expect(practice).not.toContain('刚才你说的');
    expect(practiceHost).not.toContain('仅用于练习，不写入其他应用或历史记录');
    expect(pages).not.toContain('开始使用 Pressay');
    expect(pages).not.toContain('quotaFootnote');
    expect(steps).not.toContain('接下来两分钟');
    expect(steps).not.toContain('不会被乱猜');
  });

  it('Esc 中止不带阶段条件：录音期与整理期都即刻结算，只决定送不送', () => {
    const voiceIpc = source('src/main/ipc/voice.ts');
    const controller = source('src/main/voice/voice-run-controller.ts');

    // The "close" segment of the capsule shares the same abort entry as the global Esc key.
    expect(voiceIpc).toContain('voiceRunController.abortActiveTasks()');
    const abort = controller.slice(
      controller.indexOf('abortActiveTasks(): boolean {'),
      controller.indexOf('  cancel(): void {'),
    );
    // Aborting only decides whether to send or not, not whether to keep or not:
    // The formed text is placed in the closed state for historical purposes and will never be destroyed here; nor will it be stopped by stop() to initiate a new sorting process.
    expect(abort).toContain('this.suppressedRunId = this.state.runId');
    expect(abort).toContain("this.settleAbort(this.cancelDelivery('aborted'))");
    expect(abort).not.toContain('this.cancel()');
    expect(abort).not.toContain('this.stop(');

    // A non-gesture in-transit run (cleanup period) will be terminated globally by the native Esc.
    const runtime = source('src/main/shortcuts/shortcut-runtime.ts');

    expect(runtime).toContain('onGlobalEscape: () => voiceRunController.handleGlobalEscape()');
  });

  it('历史行与词条操作响应悬停及键盘聚焦，词条菜单打开时保持可见', () => {
    // When hovering, keyboard users will tab to an invisible delete button without any errors. Therefore, transparency can only be applied through the named class `.row-actions`.
    const theme = source('src/renderer/shared/theme.css');

    expect(theme).toMatch(/\.row-actions \{\n\s+opacity: 0;/u);
    expectSourceToContain(
      theme,
      '.group:hover .row-actions,\n  .group:focus-visible .row-actions,\n  .group:has([data-focus-visible="true"]) .row-actions {\n    opacity: 1;',
    );
    expect(theme).not.toContain('.group:focus-within .row-actions');
    const history = source('src/renderer/hub/pages/history/history-page.tsx');

    expect(history).toContain('row-actions flex min-h-9');
    const dataStyles = source('src/renderer/hub/pages/page-layout.css');
    expect(dataStyles).toContain(
      ".dictionary-cell:not(:hover, :focus-within, [data-open='true']) .dictionary-actions",
    );
    expect(history).not.toMatch(/opacity-0|group-hover:/u);
    expect(source('src/renderer/hub/pages/dictionary/dictionary-page.tsx')).not.toMatch(
      /row-actions|opacity-0|opacity-100|group-hover:/u,
    );
  });

  it('正文、转录与词条都标成用户内容，不进文档翻译器', () => {
    const dictionary = source('src/renderer/hub/pages/dictionary/dictionary-page.tsx');
    const history = source('src/renderer/hub/pages/history/history-page.tsx');

    expect(dictionary).toContain('data-user-content');
    /*
     * The interface status label for the history row must be outside the user content block.
     *
     * “Failed”“Copied”“Saved and closed” Once embedded in `<p>` of `data-user-content`
     * The document translator skipped the entire block, so these three words remain in simplified Chinese in any language, without any errors.
     */
    expectSourceToContain(
      history,
      '<div className="min-w-0 py-1.5 text-sm leading-6">{entry.text.trim() ? (<><p>',
    );
    expectSourceToContain(
      history,
      '{exitLabel ? <span className="mr-1.5 text-muted">{exitLabel}</span> : null}',
    );
    // The user content block itself is the case, and the tag is a sibling node rather than a segment within the ancestor.
    expectSourceToContain(
      history,
      ['<span', '          data-selectable', '          data-user-content'].join('\n'),
    );

    // In the guidance exercise box, there are the words just spoken by the user: "Settings" and "Dictionary" will generate a text list.
    // Without the markers, the entire text is translated into another language. The actual result is only displayed in the textarea, with the pre-set examples retained on the left side.
    const practiceHost = source('src/renderer/onboarding/practice-host.tsx');

    expect(practiceHost).toMatch(/<TextArea\s[^>]*\bdata-user-content\b/u);

    /*
     * It is indicated that the bubbles contain the user’s own entries (e.g., “Added to Dictionary: Settings”), and these entries are associated with product descriptions.
     * Found in the same string, cannot be split at this level: must block the translator entirely.
     * Just having a DOM test case where "translator respects data-no-localize" is not enough—that test case creates its own DOM.
     * These three markers can be removed without any issues, and the independent notification window now actually has a translator installed.
     */
    const bubble = source('src/renderer/shared/alert-bubble.tsx');

    expectSourceToContain(
      bubble,
      '<div id={titleId} className="cmp-notice-title" data-no-localize>{title}</div>',
    );
    expect(bubble).toMatch(
      /<div\s+id=\{descriptionId\}\s+className="cmp-notice-description"\s+data-no-localize\s*>/u,
    );
    // The text of the action button is placed on a span with a mark at each location; the text and the tick overlap in layout, and it is determined by pressing the open tag.
    const labelRenders = [...bubble.matchAll(/\{t\(item\.labelKey as MessageKey\)\}/g)];

    expect(labelRenders.length).toBeGreaterThan(0);
    for (const render of labelRenders) {
      const opening = bubble.lastIndexOf('<span', render.index);
      expect(bubble.slice(opening, render.index)).toContain('data-no-localize');
    }
    // The close button in the upper right corner is provided with semantic keys to ensure three-language accessibility.
    expect(bubble).toContain("aria-label={t('alert.close')}");
  });

  it('历史页自己说清保留与隐私边界，清空由保留时长承担', () => {
    const history = source('src/renderer/hub/pages/history/history-page.tsx');

    // According to HeroUI Pro Orders: The privacy statement is located on the line below the page name. To the right of the tool line, there is a dropdown menu for the retention period of "save history".
    expect(history.indexOf("t('history.private_note')")).toBeGreaterThan(-1);
    expect(history.indexOf("label={t('history.keep_title')}")).toBeGreaterThan(
      history.indexOf("t('history.private_note')"),
    );
    // The description of the shelf life only describes the historical records on the device.
    const catalog = source('src/shared/i18n.ts');

    expect(catalog).toContain('历史记录保存在这台设备上。「保存历史」决定本机录音和文字何时删除。');
    expect(catalog).toContain(
      'History is kept on this device. “Keep history” controls when local recordings and text are deleted.',
    );
    expect(catalog).toContain(
      '歷史紀錄儲存在這台裝置上。「保存歷史紀錄」決定何時刪除本機錄音和文字。',
    );
    // Clear only the entry for retention duration; two entries would make the retention duration look like a trivial dropdown option.
    expect(history).not.toContain('清空历史');
    expect(source('src/shared/ipc-channels.ts')).not.toContain('history:clear');
    expect(source('src/main/storage/history-store.ts')).toContain(
      "retention === 'none' ? null : historyRetentionCutoff",
    );
    expect(source('src/main/storage/history-store.ts')).toContain(
      'INSERT OR IGNORE INTO history_deletions',
    );
  });

  it('历史使用共享行结构，不按旧交付路径分档或折叠旧格式', () => {
    const history = source('src/renderer/hub/pages/history/history-page.tsx');

    expect(history).not.toContain('编辑区模式');
    expect(history).not.toContain('entry.destination');
    // The row shape is directly implemented using the contract `HISTORY_ENTRY_SCHEMA` (passthrough), and no separate version is created for the desktop.
    expect(source('src/main/storage/history-store.ts')).toContain('HISTORY_ENTRY_SCHEMA.parse');
    expect(source('src/main/storage/history-store.ts')).not.toContain(
      'DESKTOP_HISTORY_ENTRY_SCHEMA',
    );
  });

  it('文档语言只有一个持有者：页面切换不得把整窗改写成另一种语言', () => {
    // The copy is replaced after rendering by localizeDocument, scanning DOM. Therefore, "What language is the document in now" is...
    // Global fact. useDesktopLocalization has more than a dozen call points, each asynchronously setting the parameters once; if the initial value is...
    // Use the schema default language. Every time a page is switched, the newly mounted component will first rewrite the entire document into the default language.
    // I'll change it when I return from that IPC session—it actually took about one second for the English text on the window to flash.
    const i18n = source('src/renderer/shared/i18n.ts');

    expect(i18n).toContain('defaultSettingsView(bridge().app.getPlatform(), documentLocale)');
    expect(i18n).not.toMatch(
      /useBridgeState\([\s\S]{0,200}?\n\s*defaultSettingsView\([^,]*\),\n\s*\)/,
    );
    // When the language remains unchanged, do not scroll through the entire tree, otherwise the just-rendered text will shake again.
    expect(i18n).toContain('if (locale === documentLocale && documentObserver) return;');
  });

  it('词典不再提供 CSV 导入', () => {
    expect(source('src/renderer/hub/pages/dictionary/dictionary-page.tsx')).not.toContain(
      '导入 CSV',
    );
    expect(source('src/shared/ipc-channels.ts')).not.toContain('dictionary:import-csv');
  });

  it('不可恢复删除都有确认，词典文案不夸大能力', () => {
    const history = source('src/renderer/hub/pages/history/history-page.tsx');
    const dictionary = source('src/renderer/hub/pages/dictionary/dictionary-page.tsx');

    expect(history).toContain('title="删除这条记录？"');
    expect(history).toContain('setPendingRemoveId(entry.id)');
    // Refer to the Typeless desktop version for empty state copywriting; it is identical to the mobile version (dictionary「Entry and Management»). Do not exaggerate it to the point of saying "you won't be mistaken" or "it will tell you every time".
    expect(dictionary).toContain("'dictionary.empty_all_body'");
    expect(source('src/shared/i18n.ts')).toContain(
      'Pressay 会记住你独特的名称和词汇，它们由你的修改自动学到，或由你手动添加。',
    );
    expect(dictionary).not.toContain('不会把它们听错或写错');
    expect(dictionary).not.toContain('自动加入');
    expect(dictionary).not.toContain('每次都会告诉你');
  });

  it('真实练习复用正式语音状态，并把终态回显为原话与整理结果', () => {
    const practice = source('src/renderer/onboarding/practice-step.tsx');
    const controller = source('src/main/voice/voice-run-controller.ts');

    expect(practice).toContain('api.onboarding.setPracticeActive(true,');
    expect(practice).toContain('api.voice.onStateChanged');
    expect(practice).toContain('api.onboarding.onPracticeResult');
    expect(controller).toContain('completeOnboardingPractice');
    expect(controller).toContain("windowManager.send('onboarding', 'onboarding:practice-result'");
  });

  it('Dev 左 Command 在快捷键测试键盘中可见，并按真实物理键状态高亮', () => {
    const keyboard = source('src/renderer/onboarding/keyboard-map.tsx');

    expect(keyboard).toContain("key: 'LeftCommand'");
    expect(keyboard).toContain('shortcutBindingAcceptsPhysicalKey(binding, cap.key)');
    expect(keyboard).toContain('pressedKeys.includes(cap.key)');
  });

  it('登录和引导期间不让环境权限错误抢走当前任务', () => {
    const alerts = source('src/main/notifications/desktop-notifications.ts');
    const home = source('src/renderer/hub/pages/home-page.tsx');

    expect(alerts).toContain(
      '!authStore.isSignedIn || !accountStore.preferences().onboardingCompleted',
    );
    expect(alerts).toContain("this.listen(settingsEvents, 'changed', () => {");
    expect(alerts).toContain('this.relocalize()');
    expectSourceToContain(
      home,
      "t(!permissions.accessibility ? 'permission.accessibility_reason' : 'permission.microphone_reason')",
    );
    expect(home).not.toContain('还差一步就能用了');
  });
});
