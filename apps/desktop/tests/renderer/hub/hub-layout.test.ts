import { expectSourceToContain } from '../../../../../tests/support/source-matching';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { sourceFiles } from '../../support/source-files.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const hubSource = readFileSync(path.join(appRoot, 'src/renderer/hub/main.tsx'), 'utf8');
const homeSource = readFileSync(path.join(appRoot, 'src/renderer/hub/pages/home-page.tsx'), 'utf8');
const homeShellSource = readFileSync(path.join(appRoot, 'src/renderer/hub/main.tsx'), 'utf8');
const settingsSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/settings/dialog.tsx'),
  'utf8',
);
const generalSettingsSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/settings/general-pane.tsx'),
  'utf8',
);
const settingsControlsSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/settings/controls.tsx'),
  'utf8',
);
const pageLayoutSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/pages/page-layout.tsx'),
  'utf8',
);
const iconButtonSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/pages/history/icon-button.tsx'),
  'utf8',
);
const settingRowSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/settings/setting-row.tsx'),
  'utf8',
);
const aboutSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/settings/about-pane.tsx'),
  'utf8',
);
const privacySource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/settings/privacy-section.tsx'),
  'utf8',
);
const helpSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/settings/help-pane.tsx'),
  'utf8',
);
const accountSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/settings/account-pane.tsx'),
  'utf8',
);
const productUpdateSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/product-update-dialog.tsx'),
  'utf8',
);
const localizationSource = readFileSync(path.join(appRoot, 'src/shared/i18n.ts'), 'utf8');
const iconsSource = readFileSync(path.join(appRoot, 'src/renderer/shared/icons.tsx'), 'utf8');
const sidebarQuotaSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/sidebar-quota.tsx'),
  'utf8',
);
const historySource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/pages/history/history-page.tsx'),
  'utf8',
);
const dictionarySource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/pages/dictionary/dictionary-page.tsx'),
  'utf8',
);
const moreMenuSource = readFileSync(path.join(appRoot, 'src/renderer/hub/more-menu.tsx'), 'utf8');

describe('Hub 信息架构', () => {
  it('高频页面使用图标加文字，低频入口在侧栏底部分组且不再是孤立图标', () => {
    for (const label of ['首页', '历史记录', '词典']) {
      expect(hubSource).toContain(`label: '${label}'`);
    }
    // The sidebar footer contains only three infrequently used destinations. Sign-out is in the account section of Settings.
    const bottom = ['账户', '设置', '帮助'].map((label) =>
      hubSource.indexOf(`<SidebarAction label="${label}"`),
    );

    expect(hubSource).not.toMatch(/退出登录|SignOutDialog|signOut/u);
    expect(bottom.every((index) => index > -1)).toBe(true);
    expect([...bottom].sort((left, right) => left - right)).toEqual(bottom);
    expect(hubSource).toContain('mt-auto');
    expect(hubSource).not.toContain('UtilityButton');
    expect(hubSource).not.toContain('联系我们');
  });

  it('主区直接铺在页面底上独立滚动，不再包大内容卡；侧栏以 separator 细线分界', () => {
    // hub "Window Skeleton" based on HeroUI Pro application template: No large cards covering the main area, each block is a default white card.
    const mainClass = /data-testid="hub-main"[\s\S]*?className=\{`([^`]+)`\}/.exec(hubSource)?.[1];

    expect(hubSource).toContain('<main\n        data-testid="hub-main"');
    expect(hubSource).not.toContain('hub-content-card');
    expect(hubSource).not.toMatch(/<Card\b/u);
    // Top edge by platform branch: On macOS, scroll from the bottom of the title bar; on Windows, scroll from the top of the window.
    expect(mainClass).toContain("ownsTitleBar ? 'mt-[52px]' : ''");
    expect(mainClass).toContain('overflow-y-auto');
    expect(mainClass).not.toMatch(/\b(?:rounded|bg|shadow|m[rlb])-/u);
    // The inset sidebar keeps its width and 12px horizontal padding at minimum window size.
    expect(hubSource).toContain(
      '<nav className="relative flex w-[202px] shrink-0 flex-col px-3 pb-4">',
    );
    expect(hubSource).not.toMatch(/shadow-\[inset/u);
    // Three pages share the same main container: maximum width 1024px, left and right margins 20px, block spacing 16px, bottom margin 40px; page header 64px.
    expect(pageLayoutSource).toContain(
      "export const HUB_PAGE_CLASS = 'mx-auto flex w-full max-w-5xl flex-col gap-4 px-5 pb-10';",
    );
    expect(pageLayoutSource).toContain(
      '<div data-drag className="flex h-16 shrink-0 items-center justify-between gap-6">',
    );
    // The segmented text block in the details pop-up is placed on the pop-up layer, still taking the secondary card, not included in this list.
    const historyPage = historySource.slice(0, historySource.indexOf('function DetailSection'));
    for (const page of [homeSource, historyPage, dictionarySource]) {
      expect(page).toContain('className={HUB_PAGE_CLASS}');
      // The main blocks are placed directly at the bottom of the page: no nested secondary or tertiary cards are used.
      expect(page).not.toMatch(/<Card variant="(?:secondary|tertiary)"/u);
    }
    // The search box and dropdown in the tool row are set to secondary in HeroUI Pro tool rows, regardless of the surface:
    // The permanent search box of the dictionary tool bar and the retention period dropdown of the historical tool bar are directly placed at the bottom of the page, and they are not considered primary form fields.
    expect(dictionarySource).toMatch(
      /<SearchField\s+data-testid="dictionary-search"\s+variant="secondary"/u,
    );
    expect(historySource).toMatch(
      /<Select\s+label=\{t\('history\.keep_title'\)\}\s+showLabel\s+size="sm"\s+variant="secondary"/u,
    );
    for (const page of [historySource, dictionarySource]) {
      expect(page.match(/<(?:SearchField|Select)\b[^>]*variant="primary"/gu)).toBeNull();
    }
  });

  it('首页口号取展示标题 48/56，宽主区取 52/60，其余页名保持顶栏标题 20/28', () => {
    expect(homeSource).toContain(
      `<h1 className="home-title text-balance break-keep text-foreground">{t('home.title')}</h1>`,
    );
    expect(homeSource).not.toContain('text-4xl');
    expect(pageLayoutSource).toContain(
      '<h1 className="text-xl font-semibold tracking-tight text-foreground">{title}</h1>',
    );
  });

  it('洞察四卡照 Pro 统计卡行：放得下一行四张，最小窗口回落两列，数值与单位不折行', () => {
    expectSourceToContain(
      homeSource,
      '<section data-testid="home-insights" className="@container flex flex-col gap-3">',
    );
    expectSourceToContain(
      homeSource,
      '<div data-testid="home-insight-grid" className="grid grid-cols-2 gap-3 @min-[704px]:grid-cols-4">',
    );
    // Breakpoint at container query at 704px: 4 items per line in a 1200-width window, falling to 2 columns in a 900-width minimum window.
    const values =
      homeSource.match(/<div className="flex[^"]*items-baseline gap-1\.5[^"]*">/gu) ?? [];

    expect(values).toHaveLength(3);
    for (const value of values) {
      expect(value).toContain('whitespace-nowrap');
      expect(value).not.toContain('flex-wrap');
    }
  });

  it('首页按权限修复、洞察三卡、核心用法组织，额度与最近记录都不在首页', () => {
    const header = homeSource.indexOf('<header data-drag');
    const permission = homeSource.indexOf('<PermissionNotice');
    const insights = homeSource.indexOf('data-testid="home-insights"');
    const speed = homeSource.indexOf('<SpeedCard');

    expect(header).toBeGreaterThan(-1);
    expect(header).toBeGreaterThan(permission);
    expect(insights).toBeGreaterThan(permission);
    expect(speed).toBeGreaterThan(insights);
    expect(homeSource.indexOf('<TimeSavedCard')).toBeLessThan(speed);
    expect(homeSource.indexOf('<WordsCard')).toBeLessThan(speed);
    expect(homeSource).not.toContain('<AppsCard');
    expect(homeSource).not.toContain('<StreakCard');
    // Home page uses cumulative statistics for accounts. Details of local history, today, and this week are no longer included; insights only include titles, without indicating the statistical scope.
    expect(homeSource).not.toContain('home.account_totals');
    expect(homeSource).toContain('summarizeInsights(auth.stats)');
    expect(homeSource).not.toContain('api.history');
    expect(homeSource).not.toContain('wordsToday');
    expect(homeSource).not.toContain('wordsThisWeek');
    expect(homeSource).not.toContain('spokenMinutes');
    expect(homeSource).not.toContain('<RecentRow');
    expect(homeSource).not.toContain('查看全部');
    expect(homeSource).not.toContain('wordsLimitPerPeriod');
  });

  it('页内分区标题取 20/28、600 中性灰，分区头动作取 sm tertiary', () => {
    for (const key of ['home.insights', 'modes.title']) {
      expectSourceToContain(
        homeSource,
        `<h2 className="text-xl font-semibold tracking-tight text-muted">{t('${key}')}</h2>`,
      );
    }
    // The partition title is below the homepage slogan of 48/600; the entry name is taken from the HeroUI card title, which is 14/500.
    expectSourceToContain(homeSource, '<h3 className="text-sm font-medium text-foreground">');
    expect(homeSource).toMatch(/size="sm"\s+variant="tertiary"/u);
    // The tool bar has the option to cancel the selection of tertiary, and the search function now uses the SearchField instead of the icon button; the Hub page does not use the outline button.
    expect(dictionarySource).toContain(
      '<Button variant="tertiary" size="sm" onPress={clearSelection}>',
    );
    expect(dictionarySource).not.toContain('IconButton');
    expect(dictionarySource).not.toMatch(/searching|setSearching|restoreSearchFocus/u);
    for (const source of [
      hubSource,
      homeSource,
      historySource,
      dictionarySource,
      sidebarQuotaSource,
    ]) {
      expect(source).not.toContain('variant="outline"');
    }
  });

  it('空状态照 Pro 模板是图标块加标题与说明，不放品牌符号；确认框保留右上角关闭', () => {
    const empty = pageLayoutSource.slice(
      pageLayoutSource.indexOf('export function EmptyState'),
      pageLayoutSource.indexOf('export function SegmentedTabs'),
    );

    expect(empty).toContain(
      'className="flex size-12 items-center justify-center rounded-2xl bg-surface text-muted shadow-surface"',
    );
    expect(empty).toContain(
      '<div className="text-base font-semibold text-foreground">{title}</div>',
    );
    expect(empty).toContain('<p className="max-w-[320px] text-sm text-muted">{description}</p>');
    expect(empty).not.toContain('PressayMark');
    expect(
      historySource.match(/<EmptyState\s+icon=\{<HistoryIcon size=\{20\} \/>\}/gu),
    ).toHaveLength(2);
    // No results found for one or three tags sharing the same empty state. Please change the description according to the tags.
    expect(dictionarySource.match(/<EmptyState\s+icon=\{</gu)).toHaveLength(2);
    const modalSource = readFileSync(path.join(appRoot, 'src/renderer/shared/modal.tsx'), 'utf8');

    expect(modalSource).toContain('<AlertDialog.CloseTrigger aria-label="关闭" />');
    // When not allowed to be removed (writing or deleting in transit), the close button in the upper right corner will become ineffective together with Esc and the dot mask.
    expect(modalSource).toContain(
      '<HeroModal.CloseTrigger aria-label="关闭" isDisabled={!isDismissable} />',
    );
  });

  it('用法区承载改键入口，洞察不再展示速度表', () => {
    expect(homeSource.indexOf('data-testid="home-mode-guide"')).toBeGreaterThan(
      homeSource.indexOf('<SpeedCard'),
    );
    expect(homeSource.indexOf("'home-shortcut-edit'")).toBeGreaterThan(
      homeSource.indexOf('data-testid="home-mode-guide"'),
    );
    expect(homeSource).not.toContain('GAUGE_ARC');
    expect(homeSource).not.toContain('欢迎使用 Pressay');
    expect(homeSource).toContain('<ShortcutKeys binding={binding} variant="light" />');
    expect(homeSource).toContain('<ShortcutRecorder');
    expect(homeSource).not.toContain('<PressayMark');
    expect(homeSource).not.toContain('linear-gradient');
    // Data retrieval, rounding, and display granularity are all shared across all endpoints in the @pressay/insights module; only the page is shown.
    expect(homeSource).toContain("from '@pressay/insights'");
    expect(homeSource).not.toContain('/ 60_000');
  });

  it('侧栏额度卡沉在高频页面与低频入口之间，升级入口打开官网套餐说明', () => {
    const quota = hubSource.indexOf('<SidebarQuota />');

    expect(quota).toBeGreaterThan(hubSource.indexOf('NAV_ITEMS.map'));
    expect(quota).toBeLessThan(hubSource.indexOf('<SidebarAction label="账户"'));
    expectSourceToContain(sidebarQuotaSource, '<Card data-testid="sidebar-quota"');
    expectSourceToContain(sidebarQuotaSource, '<Meter');
    expectSourceToContain(sidebarQuotaSource, "t('quota.get_more')");
    expectSourceToContain(
      sidebarQuotaSource,
      "t(realtime ? 'quota.upgrade_pro' : 'quota.upgrade')",
    );
    expectSourceToContain(sidebarQuotaSource, "localizedBillingUrl(locale, 'pricing')");
    expectSourceToContain(sidebarQuotaSource, 'window.open(pricingUrl)');
    expectSourceToContain(sidebarQuotaSource, 'pro || !pricingUrl');
    // Does not appear as a whole block when there are no snapshots or unlimited (Pro) mode; see sidebar-plan.dom.test.ts for behavioral examples.
    expectSourceToContain(sidebarQuotaSource, 'if (!quota || !limit) return null;');
    expect(sidebarQuotaSource).not.toContain('quota.notify_pro');
    expect(sidebarQuotaSource).not.toContain('checkout');
  });

  it('历史行是时间、正文、动作三列网格，动作是悬停才浮出的图标钮', () => {
    // Row-based components: The three segmented copies in the details pop-up are also icon buttons of the same scale and do not belong to the row category.
    const row = historySource.slice(
      historySource.indexOf('function HistoryRow'),
      historySource.indexOf('function HistorySkeleton'),
    );

    expectSourceToContain(row, 'className="group grid grid-cols-[58px_minmax(0,1fr)_auto]');
    // The hover and focus of the paired transparent elements are only applied by `.row-actions`; they are often displayed when there is a fault record, a persistent retry option, a copy receipt is active, a retry process is in progress, or the menu is open.
    expectSourceToContain(
      row,
      "className={`row-actions -my-[5px] ml-4 flex shrink-0 items-center gap-1${needsAttention || retry || copied || recovery.busy || menuOpen ? ' opacity-100' : ''}`}",
    );
    expect(row).not.toMatch(/opacity-0|group-hover|hover:bg/u);
    expectSourceToContain(row, '{copied ? <CheckIcon /> : <CopyIcon />}');
    expectSourceToContain(row, '<EyeIcon />');
    expectSourceToContain(row, '<FlagIcon />');
    // For details, copying, and feedback, use "ghost"; dangerous deletion income is available in more menus. There is no separate deletion button within the row.
    expect(row.match(/<IconButton\b/gu)).toHaveLength(3);
    expect(row.match(/<IconButton variant="ghost"/gu)).toHaveLength(2);
    expectSourceToContain(
      row,
      '<IconButton variant="ghost" label={t(\'feedback.title\')} onPress={onFeedback}>',
    );
    expect(row).toMatch(/<IconButton\s+variant="ghost"\s+label=\{copyLabel\}/u);
    expect(row).not.toMatch(/danger-soft|action\.delete|variant="tertiary"/u);
    expectSourceToContain(row, '<MoreMenu label={t(\'action.more\')} variant="ghost"');
    expectSourceToContain(
      row,
      "<MoreMenuItem icon={<TrashIcon />} danger onSelect={onRemove}>{t('history.delete_transcript')}</MoreMenuItem>",
    );
    // The menu only includes retry transcription and delete transcription options; there are no playback items. Retry transcription is only available for lines with text, not instructions or translations, and where local recording is still available. The option is not selectable during processing.
    expectSourceToContain(
      row,
      "const modelResult = command || entry.history?.inputMode === 'translation';",
    );
    expectSourceToContain(row, 'const retryTranscript = hasText && !modelResult && available;');
    expectSourceToContain(
      row,
      '<MoreMenuItem icon={<RetryIcon />} disabled={recovery.busy} onSelect={() => void recovery.recover(true)}>',
    );
    expect(row.match(/<MoreMenuItem\b/gu)).toHaveLength(2);
    expect(row).not.toMatch(/playback|playing|<Play\b|<Square\b/u);
    // The status bit is just text with explanations, no "Restore Text" button: The way to retrieve the text is the "Retry" button that is always visible on the right side.
    expectSourceToContain(
      row,
      '<RecordingStatusNote recording={entry.recording} recovery={recovery} t={t} />',
    );
    expect(row).not.toContain("'recordings.recover'");
    expect(row.indexOf("t('history.retry_transcript')")).toBeLessThan(
      row.indexOf("t('history.delete_transcript')"),
    );
    // The oral instructions are: copy, feedback, more; the command instructions are: details, copy result, feedback, more; the retry option is located at the far left of the action column.
    expect(row.indexOf('<RecordingRetryButton')).toBeLessThan(row.indexOf('<EyeIcon />'));
    expect(row.indexOf('<EyeIcon />')).toBeLessThan(row.indexOf('label={copyLabel}'));
    expect(row.indexOf('label={copyLabel}')).toBeLessThan(row.indexOf('<FlagIcon />'));
    expect(row.indexOf('<FlagIcon />')).toBeLessThan(row.search(/<MoreMenu\s/u));
    // In-line icon button uses HeroUI small size (composition button size), with the hit area extending outward to 36×36 using pseudo-elements;
    // The "More" trigger for the entry grid provides the same scale, the same hit zone, and the same tertiary base.
    for (const trigger of [iconButtonSource, moreMenuSource]) {
      expect(trigger).toMatch(/size="sm"\s+isIconOnly/u);
      expect(trigger).toContain("after:absolute after:-inset-0.5 after:content-['']");
    }

    expect(iconButtonSource).toContain("variant = 'tertiary'");
    expect(iconButtonSource).toContain("'ghost'");
    expect(moreMenuSource).toContain("variant = 'tertiary'");
    expect(moreMenuSource).toContain('variant={variant}');
    expect(moreMenuSource).toContain("variant?: 'tertiary' | 'ghost'");
    expect(row).not.toContain('absolute');
    expect(row).not.toContain('pr-[104px]');
    // Appear only transparently: `.row-actions` cannot be resized or hidden. The width of the action bar remains unchanged, and the text does not need to be rearranged.
    const theme = readFileSync(path.join(appRoot, 'src/renderer/shared/theme.css'), 'utf8');
    const rowActions = theme.slice(
      theme.indexOf('.row-actions {'),
      theme.indexOf('.group:hover .row-actions'),
    );

    expect(rowActions).not.toMatch(/display|visibility|width|scale/u);
  });

  it('历史页头下照 Pro Orders 是说明行加工具行，不再有 Typeless 式两行卡', () => {
    const header = historySource.indexOf('<PageHeader title="历史记录" />');
    const description = historySource.indexOf('data-testid="history-description"');
    const toolbar = historySource.indexOf('data-testid="history-toolbar"');

    expect(header).toBeGreaterThan(-1);
    expect(description).toBeGreaterThan(header);
    expect(toolbar).toBeGreaterThan(description);
    expectSourceToContain(
      historySource,
      'className="max-w-[620px] text-sm text-muted">{t(\'history.private_note\')}</p>',
    );
    const tools = historySource.slice(toolbar, historySource.indexOf('{!loaded ?'));

    expect(tools.indexOf('<SegmentedTabs<HistoryMode>')).toBeLessThan(tools.search(/<Select\s/u));
    expect(historySource).not.toMatch(
      /history\.keep_note|history\.private_title|DriveIcon|LockIcon|<Separator/u,
    );
    // sm dropdown template receives 32px, 12/500 (controls.tsx) on the Select trigger box.
    expect(settingsControlsSource).toContain(
      "const SMALL_TRIGGER_CLASS = 'h-auto min-h-0 px-3 py-1.5 text-xs font-medium';",
    );
    expect(settingsControlsSource).toContain(
      "className={size === 'sm' ? SMALL_TRIGGER_CLASS : undefined}",
    );
  });

  it('列表首次读取完成前取 HeroUI Skeleton，不先闪空状态', () => {
    for (const [page, testId] of [
      [historySource, 'history-skeleton'],
      [dictionarySource, 'dictionary-skeleton'],
    ] as const) {
      expect(page).toContain('Skeleton');
      expect(page).toContain(`data-testid="${testId}" aria-busy="true"`);
      expect(page).toMatch(/\{!loaded \? \(/u);
    }
  });

  it('词典是来源筛选的网格，行尾操作随焦点、菜单和选择状态显示，编辑走弹窗', () => {
    expect(dictionarySource).toContain('grid-cols-[repeat(auto-fill,minmax(200px,1fr))]');
    for (const key of [
      'dictionary.tab_all',
      'dictionary.source_learned',
      'dictionary.source_manual',
    ]) {
      expect(dictionarySource).toContain(`'${key}'`);
    }

    expect(dictionarySource).toContain('<DictionaryEditDialog');
    expect(dictionarySource).toContain("<MoreMenu label={t('action.more')} open={menuOpen}");
    expect(dictionarySource).toContain('const selecting = selected.size > 0;');
    expect(dictionarySource).toContain(
      '<div data-testid="dictionary-cell-actions" className="flex shrink-0 items-center gap-2">',
    );
    expect(dictionarySource).not.toMatch(/row-actions|opacity-100|group-hover|hover:bg/u);
    // Checkboxes are placed on a white card with secondary styling; small visual controls maintain a quiet scale: the hit area extends outward to 36×36 using pseudo-elements.
    expect(dictionarySource).toMatch(/<Checkbox\s+data-user-content\s+variant="secondary"/u);
    expect(dictionarySource.match(/after:-inset-2\.5/gu)).toHaveLength(1);
    expect(moreMenuSource).not.toContain('TRIGGER_SIZE');
    expect(dictionarySource).not.toContain('SOURCE_GROUPS');

    expect(dictionarySource).toContain('data-filled={!!query}');
    expect(dictionarySource).toContain('data-selecting={selecting}');
    expect(dictionarySource).toContain('data-open={menuOpen}');
    expect(dictionarySource).toContain('<SearchField.ClearButton />');
  });

  it('词条格的行内更多菜单只有一份实现，页面不手写菜单与收起逻辑', () => {
    for (const page of [historySource, dictionarySource]) {
      expect(page).not.toContain('role="menu"');
      expect(page).not.toContain("addEventListener('mousedown'");
      expect(page).toContain('<MoreMenuItem');
    }

    expect(moreMenuSource).toContain('<Dropdown.Menu');
  });

  it('历史与词典的页内筛选共用同一份分段控件，不各自手写标签', () => {
    for (const page of [historySource, dictionarySource]) {
      expect(page).toContain('<SegmentedTabs<');
      expect(page).not.toContain('role="tab"');
      expect(page).not.toContain('role="tablist"');
    }
  });

  it('Hub 弹窗取 HeroUI 尺寸档与默认标题，破坏性菜单项取危险变体，不用大号按钮', () => {
    // hub "Window Skeleton": Popups only support three sizes: sm, md, and lg, and titles of 16/500. No additional pixel width or font size is provided.
    const modalSource = readFileSync(path.join(appRoot, 'src/renderer/shared/modal.tsx'), 'utf8');

    expect(modalSource).toContain('<HeroModal.Container placement="center" size={size}');
    expect(modalSource).not.toMatch(/style=\{\{ width \}\}|text-lg font-semibold/u);
    for (const file of [
      'hub/pages/history/history-page.tsx',
      'hub/pages/dictionary/dictionary-add-dialog.tsx',
      'hub/pages/dictionary/dictionary-edit-dialog.tsx',
      'shared/update-dialog.tsx',
      'hub/product-update-dialog.tsx',
      'shared/language-picker.tsx',
      'shared/shortcut-recorder.tsx',
    ]) {
      expect(readFileSync(path.join(appRoot, 'src/renderer', file), 'utf8')).not.toMatch(
        /<Modal\b[^>]*\bwidth=/u,
      );
    }
    // Deletion is a destructive item: The deletion markers in the additional menu are marked as danger. The menu items adopt the HeroUI dangerous variant, and the icons have the same color.
    expect(moreMenuSource).toContain("variant={item.props.danger ? 'danger' : 'default'}");
    expect(moreMenuSource).not.toContain('min-w-[140px]');
    expect(dictionarySource).toContain('<MoreMenuItem danger onSelect={onRemove}>');
    // AlertDialog is designed to be 400 pixels wide as per the official example; Modal takes sm/md/lg size versions.
    expect(modalSource).toContain(
      '<AlertDialog.Dialog role="dialog" className="sm:max-w-[400px]">',
    );
    expect(modalSource).not.toContain('size="full"');
    // Header actions should use smaller font sizes; no buttons on the Hub should be in large font sizes.
    expect(dictionarySource).toContain('<Button size="sm" onPress={() => setAdding(true)}>');
    for (const source of [
      hubSource,
      homeSource,
      historySource,
      dictionarySource,
      accountSource,
      sidebarQuotaSource,
    ]) {
      expect(source).not.toMatch(/<Button[^>]*size="lg"/u);
    }
  });

  it('设置弹窗的导航状态只用深浅模式语义色', () => {
    expect(settingsSource).not.toContain('text-[rgba(17,17,17,1)]');
    expect(settingsSource).not.toContain('bg-[rgba(119,119,119');
  });

  it('设置弹窗导航与侧栏是同一套导航语言，不各自为政', () => {
    // hub: Use the same font size, font weight, line height, rounded corners, and selected state. The hierarchy is determined only by the container in which it is placed—the same NavButton is shared in two locations.
    const navButtonSource = readFileSync(
      path.join(appRoot, 'src/renderer/hub/nav-button.tsx'),
      'utf8',
    );

    expect(homeShellSource).toContain('<NavButton');
    expect(settingsSource).toContain('<NavButton');
    // Selected state: HeroUI Pro sidebar; neutral default background with 500 characters; unselected items only have muted icons.
    expect(navButtonSource).toContain("current ? 'bg-default font-medium' : 'font-normal'");
    expect(navButtonSource).toContain("current ? '' : 'text-muted'");
    expect(navButtonSource).toContain('rounded-2xl px-2');
    expect(navButtonSource).not.toMatch(/accent/u);
    expect(settingsSource).not.toContain('nav-active');
    // The old 14px/16px font-normal is causing Chinese characters to be crowded together and unable to separate.
    expect(settingsSource).not.toContain('leading-[16px] font-normal');
  });

  it('两套侧栏主图标同取 Gravity UI 官方几何、默认 16px，不再另设描边档', () => {
    expect(iconsSource).toContain('function GravityIcon({ size = 16, className }: IconProps)');
    expect(iconsSource).not.toMatch(/strokeWidth|variant/u);
    expect(hubSource).not.toContain('variant="navigation"');
    expect(settingsSource).not.toContain('variant="navigation"');
    for (const name of [
      'HomeIcon',
      'HistoryIcon',
      'DictionaryIcon',
      'UserIcon',
      'GearIcon',
      'HelpIcon',
    ]) {
      expect(hubSource).toContain(`<${name} />`);
    }
    for (const name of ['UserIcon', 'GearIcon', 'InfoIcon', 'HelpIcon']) {
      expect(settingsSource).toContain(`<${name} />`);
    }
  });

  it('设置标题固定、正文独立滚动，切换分区不继承旧滚动位置', () => {
    const header = settingsSource.indexOf('<header className="flex h-[68px] shrink-0');
    const scroller = settingsSource.indexOf('data-testid="settings-content-scroll"');

    expect(header).toBeGreaterThan(-1);
    expect(scroller).toBeGreaterThan(header);
    expect(settingsSource).toContain('min-h-0 flex-1 scrollbar-thin overflow-y-auto');
    expect(settingsSource).toContain('scrollRef.current?.scrollTo({ top: 0 })');
  });

  it('设置正文限制阅读宽度；下拉、弹出选择器与快捷键录制框同一个 HeroUI Select 触发框形制', () => {
    for (const pane of [accountSource, generalSettingsSource, aboutSource, helpSource]) {
      expect(pane).toContain('max-w-[700px]');
    }

    expect(settingsControlsSource).not.toContain('PencilIcon');
    expect(settingsControlsSource).not.toContain('ChevronRightIcon');
    expect(settingsControlsSource).toContain('export const PICKER_WIDTH = 228;');
    // The dropdown is HeroUI Select (no native <select> anymore); the pop-up selector shares PickerButton with the recording box.
    // It is also the trigger box for HeroUI Select: same width, same height, same rounded corners, same background color, no longer a pill button.
    const select = settingsControlsSource.slice(
      settingsControlsSource.indexOf('export function Select'),
    );
    const picker = settingsControlsSource.slice(
      settingsControlsSource.indexOf('export function PickerButton'),
      settingsControlsSource.indexOf('export function ValueBox'),
    );
    const valueBox = settingsControlsSource.slice(
      settingsControlsSource.indexOf('export function ValueBox'),
      settingsControlsSource.indexOf('export function Select'),
    );

    expect(select).toContain('<HeroSelect');
    expect(select).toContain('<HeroSelect.Indicator />');
    expect(select).toContain('width = PICKER_WIDTH');
    expect(select).toContain("variant = 'secondary'");
    expect(picker).toMatch(
      /<HeroSelect\s+data-picker-trigger[\s\S]*variant="secondary"[\s\S]*allowsEmptyCollection\s+isOpen=\{false\}/u,
    );
    expect(picker).toContain('style={{ width: PICKER_WIDTH }}');
    expect(picker).toContain('<HeroSelect.Trigger aria-haspopup="dialog">');
    expect(picker).toContain('{chevron ? <HeroSelect.Indicator /> : null}');
    expect(picker).not.toMatch(/<Button\b|variant="tertiary"|ChevronDownIcon/u);
    expect(settingsControlsSource).not.toMatch(
      /<select\b|<option\b|select__|className=\{PICKER_FRAME\}/u,
    );
    expect(valueBox).toContain('<PickerButton');
    expect(generalSettingsSource).toContain('<PickerButton label={title} chevron={false}');
    // The keycap is 20px high, and the recording box is the same 36px as the adjacent dropdown.
    expect(generalSettingsSource).toContain(
      '<ShortcutKeys binding={binding} variant="light" className="h-5" />',
    );
    expect(settingsControlsSource).not.toContain('ChevronDownIcon');
  });

  it('设置行控件统一贴右对齐，同组相邻行之间是 1px Separator，组标题下与标题栏下不画横线', () => {
    const row = settingRowSource.slice(
      settingRowSource.indexOf('export function SettingRow'),
      settingRowSource.indexOf('export function SettingSection'),
    );
    const section = settingRowSource.slice(
      settingRowSource.indexOf('export function SettingSection'),
    );

    expect(row).toContain('flex shrink-0 items-center justify-end');
    expect(row).not.toContain('w-[228px]');
    expect(section).not.toContain('border-b');
    expect(section).not.toContain('icon');
    // HeroUI Pro Settings: Only insert a HeroUI Separator between adjacent lines. Do not draw a separator above the first line or below the last line.
    expect(section).toContain('{index > 0 ? <Separator /> : null}');
    expect(section).toContain('const rows = Children.toArray(children);');
    expect(settingsSource).not.toContain('border-b');
    expect(settingsSource).not.toContain('h-px');
    // The switch is a HeroUI Switch. It is placed to the right of buttons and selection entries, with the right edge lying on the same line.
    expectSourceToContain(settingRowSource, '<HeroSwitch isSelected={checked}');
    // The button at the end uses a smaller size from HeroUI, and a pop-up allows selection of the entry size, with a default size of 36px selected from the dropdown.
    expect(settingsControlsSource).toContain('<Button\n      data-tone={tone}');
    expect(settingsControlsSource).toMatch(/data-tone=\{tone\}[\s\S]*?size="sm"/u);
    const picker = settingsControlsSource.slice(
      settingsControlsSource.indexOf('export function PickerButton'),
      settingsControlsSource.indexOf('export function ValueBox'),
    );

    expect(picker).not.toMatch(/\bsize=/u);
    // Exit login is the only permanent footer action in the account partition: a tertiary medium-sized button located below the dangerous area, right-aligned at the bottom of the page.
    expect(accountSource).toContain('flex min-h-full w-full max-w-[700px] flex-col');
    expect(accountSource).toMatch(
      /<div className="mt-auto flex justify-end pt-8">\s*<Button variant="tertiary" onPress=\{\(\) => setSignOutOpen\(true\)\}>\s*退出登录/u,
    );
    expect(accountSource).not.toContain('<PillButton label="退出登录"');
    expect(accountSource).toContain(
      '<SignOutDialog open={signOutOpen} onClose={() => setSignOutOpen(false)} />',
    );
    expect(settingsControlsSource).toContain('<HeroSelect.Trigger\n');
    // Set the line for partition not to display small text: The switch that takes effect once set does not need to be explained again.
    expect(generalSettingsSource).not.toMatch(/<SettingRow[^>]*description=/u);
    // When automatic microphone selection is performed, the actual device is written into the selection box parentheses, but it cannot be fully included due to space constraints at the end of the box.
    expectSourceToContain(generalSettingsSource, "t('settings.auto_device', { value })");
    expect(localizationSource).toContain("'settings.auto_device': '自动选择（{value}）'");
  });

  it('设置四个分区都在弹窗内打开，导航不混站外链接', () => {
    const order = [
      "key: 'account'",
      "key: 'general', label: '设置'",
      "key: 'about'",
      "key: 'help'",
    ].map((token) => settingsSource.indexOf(token));

    expect(settingsSource).not.toContain("key: 'privacy'");
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(settingsSource).not.toContain('window.open');
    expect(settingsSource).not.toContain('ExternalLinkIcon');
    // The title bar will only display the current partition name, without the "Pressay Settings" and partition summary.
    expect(settingsSource).toContain('{SECTIONS.find((item) => item.key === shown)?.label}');
    expect(settingsSource).not.toContain('SECTION_SUMMARIES');
    // The help section on the Hub side opens the help section for settings, rather than directly opening the browser.
    expect(hubSource).toContain("setSettingsSection('help')");
    expect(hubSource).toContain("setSettingsSection('general')");
    expect(hubSource).not.toContain("localizedWebUrl(locale, '/help')");
  });

  it('设置控件复用可见标题作为无障碍名称，小型开关保留足够命中区域', () => {
    expect(settingRowSource).toContain('<SettingRowLabelContext.Provider value={title}>');
    expect(settingRowSource).toContain('aria-label={accessibleLabel}');
    // The switch hit area is a dedicated section of tags provided by the HeroUI Switch, no longer with a custom 36×36 border.
    expect(settingRowSource).toContain('<HeroSwitch.Content>');
    expect(settingsControlsSource).toContain('useSettingControlLabel');
  });

  it('音频分区只提供已兑现的语义回执开关', () => {
    expect(generalSettingsSource).toContain('title="交互声音"');
    expect(generalSettingsSource).toContain('checked={device.interactionSounds}');
    expect(generalSettingsSource).not.toContain('title="语音输入时静音"');
    expect(generalSettingsSource).toContain('title="麦克风"');
  });

  it('设置分区只放设了即生效的选项，隐私组收在最后', () => {
    const order = [
      "title={t('modes.dictation')}",
      'title="界面语言"',
      'title="常用口述语言"',
      "title={t('punctuation.title')}",
      "title={t('modes.target')}",
      'title="麦克风"',
      'title="交互声音"',
      'title="登录时启动应用"',
      'title="在 Dock 中显示应用"',
      '<PrivacySection',
    ].map((token) => generalSettingsSource.indexOf(token));

    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    // Language variants have no recognition or sorting capabilities, set to ineffective, leaving no entry.
    expect(generalSettingsSource).not.toContain('languageVariants');
    expect(
      existsSync(path.join(appRoot, 'src/renderer/hub/settings/language-variants-dialog.tsx')),
    ).toBe(false);
    expect(generalSettingsSource).toContain('preferences.punctuationStyle');
    expect(generalSettingsSource).toContain('preferences: { punctuationStyle }');
    expect(generalSettingsSource).toContain('preferences.speechProvider');
    expect(privacySource).toContain('settings.speech.priority');
    // Language is a soft hint, leave it blank for the default value; description is included within the selector, and the line itself does not have a small font.
    expectSourceToContain(
      generalSettingsSource,
      "description={t('settings.spoken_limit', {count: MAX_SPOKEN_LANGUAGES})}",
    );
    expect(localizationSource).toContain(
      '最多 {count} 种常用语言作为识别软提示，留空使用默认语言。',
    );
    expect(localizationSource).not.toContain('顺序表示识别提示优先级');
    expect(privacySource).toContain('<SettingSection title="隐私">');
    expectSourceToContain(privacySource, 'bridge().speech.getProviders()');
    expect(privacySource).not.toContain('updateSpeechProvider');
  });

  it('隐私先说明直传，再分别披露实时识别、文件识别和本机录音', () => {
    const order = ['overview', 'live', 'file', 'local'].map((key) =>
      privacySource.indexOf(`t('settings.privacy.${key}')`),
    );

    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(privacySource).toContain('https://elevenlabs.io/privacy-policy');
    expect(privacySource).toContain('onPress={onOpenHistory}');
  });

  it('关于是只读页：版本与检查更新之后依次是隐私政策、服务条款', () => {
    const order = ['title="版本"', "open('/privacy')", "open('/terms')"].map((token) =>
      aboutSource.indexOf(token),
    );

    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(aboutSource).toContain('label="检查更新"');
    // Only internal paths are stored. The language prefix is determined by localizedWebUrl based on the current interface language.
    // Writing fixed URLs will send English and Chinese users to Simplified Chinese websites (the localization rules).
    expect(aboutSource).toContain('window.open(localizedWebUrl(locale, path))');
    expect(aboutSource).not.toContain('https://pressay.ai');
    // Version notes are included in the help, no need to repeat the "View Product Updates" section; both switches and guidance do not belong under "About".
    expect(aboutSource).not.toContain('查看产品更新');
    expect(aboutSource).not.toContain('/updates');
    expect(aboutSource).not.toContain('Switch');
    expect(aboutSource).not.toContain('openOnboarding');
  });

  it('帮助分区依次提供使用引导、帮助中心、版本说明与联系我们', () => {
    const order = [
      'title="使用引导"',
      'title="帮助中心"',
      'title="版本说明"',
      "title={t('help.contact_us')}",
    ].map((token) => helpSource.indexOf(token));

    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(helpSource).toContain('bridge().windows.openOnboarding()');
    expect(helpSource).toContain("open('/help')");
    expect(helpSource).toContain("open('/updates')");
    expect(helpSource).toContain('window.open(localizedWebUrl(locale, path))');
  });

  it('隐私组只有语音识别服务，不摆事件与本地诊断开关', () => {
    for (const token of [
      'diagnosticsEnabled',
      'diagnostics.',
      '导出诊断包',
      '删除本地诊断数据',
      '记录本地诊断事件',
      'productAnalyticsEnabled',
      '分享使用事件',
      '<Switch',
    ]) {
      expect(privacySource).not.toContain(token);
    }

    expect(generalSettingsSource).not.toContain('productAnalyticsEnabled');
    expect(
      sourceFiles(path.join(appRoot, 'src/main')).some(
        (file) => path.basename(file) === 'prodlog.ts',
      ),
    ).toBe(false);
  });

  it('额度有限的免费版在账户页看到升级入口，打开当前语言的定价页', () => {
    expect(accountSource).toContain("typeof auth.quota?.wordsLimitPerPeriod === 'number'");
    expect(accountSource).toContain("label={t('quota.upgrade')}");
    // "Upgrade" is consistent with the sidebar quota card, taking primary. It is the only item in the settings that is set to primary.
    expect(accountSource.match(/tone="upsell"/gu)).toHaveLength(1);
    expect(settingsControlsSource).toContain("tone === 'upsell' ? 'primary'");
    expect(accountSource).toContain("localizedBillingUrl(locale, 'pricing')");
    expect(accountSource).toContain('upgradable && pricingUrl');
    expect(accountSource).toContain('window.open(pricingUrl)');
    expect(accountSource).toContain("localizedBillingUrl(locale, 'billing')");
    expect(accountSource).toContain('window.open(billingUrl)');
  });

  it('已完成引导的正式用户复用更新入口认识三模式', () => {
    expect(hubSource).toContain(
      "runtimeProfileFromSearch(window.location.search) !== 'production'",
    );
    expect(hubSource).toContain('shouldTeachThreeModes(settings)');
    expect(hubSource).toContain('lastSeenProductUpdateRevision: LATEST_PRODUCT_UPDATE_REVISION');
    expect(productUpdateSource).toContain("t('updates.three_modes_title')");
    expect(productUpdateSource).toContain('ShortcutKeys');
    expect(productUpdateSource).not.toContain('ShortcutRecorder');
  });
});
