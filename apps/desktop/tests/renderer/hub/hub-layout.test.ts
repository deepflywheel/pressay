import { expectSourceToContain } from '../../../../../tests/support/source-matching';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { sourceFiles } from '../../support/source-files.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const hubSource = readFileSync(path.join(appRoot, 'src/renderer/hub/main.tsx'), 'utf8');
const homeSource = readFileSync(path.join(appRoot, 'src/renderer/hub/pages/home-page.tsx'), 'utf8');
const homeStyles = readFileSync(path.join(appRoot, 'src/renderer/hub/pages/home-page.css'), 'utf8');
const accountMenuSource = readFileSync(
  path.join(appRoot, 'src/renderer/hub/account-menu.tsx'),
  'utf8',
);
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
    const menu = accountMenuSource;
    expect(hubSource.indexOf('<AccountMenu')).toBeGreaterThan(hubSource.indexOf('mt-auto'));
    expect(menu).toContain("aria-label={t('sidebar.menu')}");
    expect(menu).toContain('<Dropdown.Popover placement="top start"');
    expect(menu).toContain('id="account"');
    expect(menu).toContain('<SignOutDialog');
    expect(menu).toContain('profile-landscape');
    for (const section of ['general', 'help', 'about']) expect(menu).toContain(`'${section}'`);
    expect(hubSource).not.toContain('SidebarAction');
  });

  it('侧栏内嵌，主区无外框，固定筛选工具栏并独立滚动结果', () => {
    const mainClass = /data-testid="hub-main"\s+className="([^"]+)"/u.exec(hubSource)?.[1];
    expect(mainClass).toContain('overflow-y-auto');
    expect(mainClass).not.toMatch(/\b(?:rounded|bg|shadow|mt)-/u);
    expect(hubSource).not.toMatch(/<Card\b/u);
    expect(hubSource).toContain('ownsTitleBar ? <div data-drag');
    expect(hubSource).toContain('w-[202px] shrink-0 flex-col rounded-[19px] bg-background px-3');
    // Only the results scroll. Keep the title and filters in reach during a batch action.
    const style = readFileSync(
      path.join(appRoot, 'src/renderer/hub/pages/page-layout.css'),
      'utf8',
    );
    expect(style).toMatch(/\.data-page\s*\{[^}]*--page-inset: 28px;[^}]*height: 100%;/u);
    expect(style).toMatch(/\.data-scroll\s*\{[^}]*min-height: 0;[^}]*overflow-y: auto;/u);
    expect(pageLayoutSource).toContain(
      '<div data-drag className="flex min-h-10 shrink-0 items-center justify-between gap-6">',
    );
    for (const page of [historySource, dictionarySource]) {
      expect(page).toContain('className="data-page"');
      expect(page).toContain('className="data-scroll"');
      expect(page.indexOf('className="data-scroll"')).toBeGreaterThan(
        page.indexOf('className="data-toolbar"'),
      );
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

  it('首页山景和自适应标题与其他页面的顶栏标题区分', () => {
    expect(homeSource).toContain('home-panorama pressay-ridge');
    expect(homeSource).toContain('<h1 className="home-title text-balance text-foreground">');
    expect(homeStyles).toContain('font-size: clamp(32px, 4.8cqw, 41px)');
    expect(homeStyles).toContain('mask-composite: intersect');
    expectSourceToContain(
      pageLayoutSource,
      '<h1 className="text-[32px] leading-10 font-semibold tracking-tight text-foreground">{title}</h1>',
    );
  });

  it('洞察四项以分隔线对齐，最小窗口回落两列，数值与单位不折行', () => {
    expect(homeSource).toContain("aria-label={t('home.insights')}");
    expect(homeSource).toContain('data-testid="home-insight-grid" className="home-values"');
    expect(homeStyles).toContain('grid-template-columns: 0.76fr 1fr 1fr 0.91fr;');
    expect(homeStyles).toContain('border-left: 1px solid var(--separator);');
    expect(homeStyles).toContain('@container home (width < 780px)');
    expect(homeStyles).toContain('grid-template-columns: 1fr 1fr;');
    const values =
      homeSource.match(/<div className="flex[^"]*items-baseline gap-1\.5[^"]*">/gu) ?? [];

    expect(values).toHaveLength(3);
    for (const value of values) {
      expect(value).toContain('whitespace-nowrap');
      expect(value).not.toContain('flex-wrap');
    }
  });

  it('首页按权限修复、四项洞察、核心用法组织，额度与最近记录都不在首页', () => {
    const header = homeSource.indexOf('data-testid="home-intro"');
    const permission = homeSource.indexOf('<PermissionNotice');
    const insights = homeSource.indexOf('data-testid="home-insights"');
    const speed = homeSource.indexOf('<SpeedCard');

    expect(header).toBeGreaterThan(-1);
    expect(permission).toBeGreaterThan(header);
    expect(insights).toBeGreaterThan(permission);
    expect(speed).toBeGreaterThan(insights);
    expect(homeSource.indexOf('<TimeCard')).toBeLessThan(speed);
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

  it('输入方式逐行排列，编辑与试用入口使用轻量动作', () => {
    expect(homeSource).toContain('className="home-mode"');
    expect(homeSource).toContain("t('home.mode_title')");
    expect(homeSource).toContain("t('help.setup_guide')");
    expect(homeSource).toContain('bridge().windows.openOnboarding()');
    expect(homeStyles).toContain('min-height: 65px;');
    expect(homeSource).toMatch(/size="sm"\s+variant="ghost"/u);
    // The header switches between adding a word and finishing batch mode.
    expect(dictionarySource).toContain(
      'onPress={selecting ? finishSelecting : () => setAdding(true)}',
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

  it('空状态使用圆形底图标加标题与说明，不放品牌符号；确认框保留右上角关闭', () => {
    const empty = pageLayoutSource.slice(
      pageLayoutSource.indexOf('export function EmptyState'),
      pageLayoutSource.indexOf('export function SegmentedTabs'),
    );

    expect(empty).toContain(
      'className="mb-2 flex size-14 shrink-0 items-center justify-center rounded-full bg-default text-foreground"',
    );
    expect(empty).toContain(
      '<div className="text-base font-semibold text-foreground">{title}</div>',
    );
    expect(empty).toContain(
      'className="max-w-[320px] text-pretty text-sm leading-relaxed text-muted"',
    );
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
    expect(homeSource).toContain('<ShortcutKeys binding={binding} />');
    expect(homeSource).toContain('<ShortcutRecorder');
    expect(homeSource).not.toContain('<PressayMark');
    expect(homeSource).not.toContain('linear-gradient');
    // Data retrieval, rounding, and display granularity are all shared across all endpoints in the @pressay/insights module; only the page is shown.
    expect(homeSource).toContain("from '@pressay/insights'");
    expect(homeSource).not.toContain('/ 60_000');
  });

  it('侧栏用量位于主导航和账户菜单之间，升级链接进入官网定价页', () => {
    const quota = hubSource.indexOf('<SidebarQuota auth={auth}');
    expect(quota).toBeGreaterThan(hubSource.indexOf('NAV_ITEMS.map'));
    expect(quota).toBeLessThan(hubSource.indexOf('<AccountMenu'));
    expect(sidebarQuotaSource).toContain('<aside data-testid="sidebar-quota"');
    expect(sidebarQuotaSource).toContain('<Meter');
    expect(sidebarQuotaSource).toContain("'quota.realtime_title' : 'quota.get_more'");
    expect(sidebarQuotaSource).toContain("t('quota.upgrade_pro')");
    expect(sidebarQuotaSource).toContain("localizedBillingUrl(locale, 'pricing')");
    expect(sidebarQuotaSource).toContain('window.open(pricingUrl)');
    expect(sidebarQuotaSource).toContain("!quota || !limit || auth.entitlement?.source === 'pro'");
    expect(sidebarQuotaSource).not.toMatch(/checkout|<Card/u);
  });

  it('历史行是时间、正文、动作三列网格，动作是悬停才浮出的图标钮', () => {
    // Row-based components: The three segmented copies in the details pop-up are also icon buttons of the same scale and do not belong to the row category.
    const row = historySource.slice(
      historySource.indexOf('function HistoryRow'),
      historySource.indexOf('function HistorySkeleton'),
    );

    expectSourceToContain(row, 'className="group history-row"');
    const style = readFileSync(
      path.join(appRoot, 'src/renderer/hub/pages/page-layout.css'),
      'utf8',
    );
    expect(style).toMatch(
      /\.history-row\s*\{[^}]*display: grid;[^}]*grid-template-columns: 60px minmax\(0, 1fr\) auto;/u,
    );
    expect(style).toContain('.history-row .row-actions');
    expect(style).toContain('min-width: 152px;');
    // The hover and focus of the paired transparent elements are only applied by `.row-actions`; they are often displayed when there is a fault record, a persistent retry option, a copy receipt is active, a retry process is in progress, or the menu is open.
    expectSourceToContain(
      row,
      "className={`row-actions flex min-h-9 items-center justify-end gap-1 text-muted${needsAttention || retry || copied || recovery.busy || menuOpen ? ' opacity-100' : ''}`}",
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
      "const modelResult = entry.mode === 'command' || entry.mode === 'translation';",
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

  it('历史页头保留本地存储说明与工具行，滚动区域仅含列表', () => {
    const header = historySource.indexOf('<PageHeader title="历史记录" />');
    const description = historySource.indexOf('data-testid="history-description"');
    const toolbar = historySource.indexOf('data-testid="history-toolbar"');

    expect(header).toBeGreaterThan(-1);
    expect(description).toBeGreaterThan(header);
    expect(toolbar).toBeGreaterThan(description);
    expectSourceToContain(
      historySource,
      'className="mt-3 text-sm leading-relaxed text-muted">{t(\'history.private_note\')}</p>',
    );
    const tools = historySource.slice(toolbar, historySource.indexOf('{!loaded ?'));

    expect(tools).toContain('data-testid="data-scroll"');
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
    const style = readFileSync(
      path.join(appRoot, 'src/renderer/hub/pages/page-layout.css'),
      'utf8',
    );
    expect(dictionarySource).toContain('data-testid="dictionary-grid" className="dictionary-grid"');
    expect(style).toMatch(
      /\.dictionary-grid\s*\{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/u,
    );
    expect(style).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
    for (const key of [
      'dictionary.tab_all',
      'dictionary.source_learned',
      'dictionary.source_manual',
    ]) {
      expect(dictionarySource).toContain(`'${key}'`);
    }

    expect(dictionarySource).toContain('<DictionaryEditDialog');
    expectSourceToContain(
      dictionarySource,
      '<MoreMenu label={t(\'action.more\')} variant="ghost" open={menuOpen}',
    );
    expect(dictionarySource).toContain('const [selecting, setSelecting] = useState(false);');
    expect(dictionarySource).toContain(
      'data-testid="dictionary-cell-actions" className="dictionary-actions"',
    );
    expect(style).toContain(
      ".dictionary-cell:not(:hover, :focus-within, [data-open='true']) .dictionary-actions",
    );
    expect(dictionarySource).not.toMatch(/row-actions|opacity-100|group-hover|hover:bg/u);
    // Batch mode exposes a full-width checkbox that occupies the entire 41px tile.
    expect(dictionarySource).toMatch(/<Checkbox\s+data-user-content\s+variant="secondary"/u);
    expect(style).toMatch(
      /\.dictionary-cell :is\(\.checkbox, \.checkbox__content\)\s*\{[^}]*width: 100%;[^}]*height: 100%;/u,
    );
    expect(style).toContain('height: 41px;');
    expect(moreMenuSource).not.toContain('TRIGGER_SIZE');
    expect(dictionarySource).not.toContain('SOURCE_GROUPS');

    expect(dictionarySource).toContain('data-filled={!!query}');
    expect(dictionarySource).toContain('data-selecting={selecting}');
    expect(dictionarySource).toContain('data-open={menuOpen}');
    expect(dictionarySource).toContain('<SearchField.ClearButton />');
  });

  it('词条格的行内更多菜单只有一份实现，页面不手写菜单与收起逻辑', () => {
    for (const page of [historySource, dictionarySource]) {
      expect(page).not.toMatch(/<\w+[^>]*\srole="menu"/u);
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
    expectSourceToContain(
      dictionarySource,
      '<MoreMenuItem icon={<TrashIcon />} danger onSelect={onRemove}>',
    );
    // AlertDialog is designed to be 400 pixels wide as per the official example; Modal takes sm/md/lg size versions.
    expect(modalSource).toContain(
      '<AlertDialog.Dialog role="dialog" className="sm:max-w-[400px]">',
    );
    expect(modalSource).not.toContain('size="full"');
    // Header actions should use smaller font sizes; no buttons on the Hub should be in large font sizes.
    expectSourceToContain(
      dictionarySource,
      'className="dictionary-primary" size="sm" onPress={selecting ? finishSelecting : () => setAdding(true)}',
    );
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
    expect(settingsSource).toContain('max-h-[596px] w-full max-w-[864px]');
    expect(settingsSource).toContain('w-[184px]');
    expect(aboutSource).toContain('settings-poster pressay-ridge');
    expect(helpSource).toContain('settings-poster pressay-shore');
    expect(settingsSource).toContain("querySelector('#settings-privacy-group')");
    expect(generalSettingsSource).toContain('id="settings-privacy-group"');
  });

  it('设置弹窗导航与侧栏是同一套导航语言，不各自为政', () => {
    // hub: Use the same font size, font weight, line height, rounded corners, and selected state. The hierarchy is determined only by the container in which it is placed—the same NavButton is shared in two locations.
    const navButtonSource = readFileSync(
      path.join(appRoot, 'src/renderer/hub/nav-button.tsx'),
      'utf8',
    );

    expect(hubSource).toContain('<NavButton');
    expect(settingsSource).toContain('<NavButton');
    // Sidebar and settings use the same neutral selected surface and foreground icons.
    expect(navButtonSource).toContain("current ? 'bg-default font-semibold' : 'font-medium'");
    expect(navButtonSource).toContain("aria-current={current ? 'page' : undefined}");
    expect(navButtonSource).toContain('rounded-[10px] px-2.5 text-left text-foreground');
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
    for (const name of ['HomeIcon', 'HistoryIcon', 'DictionaryIcon']) {
      expect(hubSource).toContain(`<${name} />`);
    }
    expect(accountMenuSource).toContain('<UserIcon />');
    expect(accountMenuSource).toContain('<Icon />');
    for (const assignment of ["'general', GearIcon", "'help', HelpIcon", "'about', InfoIcon"]) {
      expect(accountMenuSource).toContain(assignment);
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
    // When automatic microphone selection is performed, the actual device is written into the selection box parentheses, but it cannot be fully included due to space constraints at the end of the box.
    expectSourceToContain(generalSettingsSource, "t('settings.auto_device', { value })");
    expect(localizationSource).toContain("'settings.auto_device': '自动选择（{value}）'");
  });

  it('弹窗内依次打开账户、设置、帮助、关于四个分区，导航不混站外链接', () => {
    const order = [
      "key: 'account'",
      "key: 'general', label: '设置'",
      "key: 'help'",
      "key: 'about'",
    ].map((token) => settingsSource.indexOf(token));

    expect(settingsSource).not.toContain("key: 'privacy'");
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(settingsSource).not.toContain('window.open');
    expect(settingsSource).not.toContain('ExternalLinkIcon');
    // The title bar will only display the current partition name, without the "Pressay Settings" and partition summary.
    expect(settingsSource).toContain('{SECTIONS.find((item) => item.key === shown)?.label}');
    expect(settingsSource).not.toContain('SECTION_SUMMARIES');
    // All settings destinations use the in-app dialog, including Help.
    expect(hubSource).toContain('onOpen={setSettingsSection}');
    for (const key of ['account', 'general', 'help', 'about']) {
      expect(accountMenuSource).toContain(`key === '${key}'`);
    }
    expect(accountMenuSource).toContain('onOpen(key)');
    expect(accountMenuSource).not.toContain('window.open');
    expect(hubSource).toContain("setSettingsSection('general')");
    expect(hubSource).not.toContain("localizedWebUrl(locale, '/help')");
  });

  it('设置控件复用可见标题作为无障碍名称，小型开关保留足够命中区域', () => {
    expect(settingRowSource).toContain(
      '<SettingRowLabelContext.Provider value={{ title, descriptionId }}>',
    );
    expect(settingRowSource).toContain('aria-label={label ?? row?.title}');
    expect(settingRowSource).toContain('aria-describedby={row?.descriptionId}');
    // The switch hit area is a dedicated section of tags provided by the HeroUI Switch, no longer with a custom 36×36 border.
    expect(settingRowSource).toContain('<HeroSwitch.Content>');
    expect(settingsControlsSource).toContain('useSettingControlLabel');
  });

  it('音频分区分别控制交互提示音和录音时的系统静音，仅系统静音行解释自动恢复', () => {
    expect(generalSettingsSource).toContain("title={t('settings.interaction_sounds')}");
    expect(generalSettingsSource).toContain('checked={device.interactionSounds}');
    expect(generalSettingsSource).toContain('checked={device.muteBackgroundAudio}');
    const describedRows = generalSettingsSource.match(/<SettingRow[^>]*description=[^>]*>/gu);
    expect(describedRows).toHaveLength(1);
    expectSourceToContain(
      describedRows![0]!,
      "<SettingRow title={t('settings.mute_background_audio')} description={t('settings.mute_background_audio_hint')}>",
    );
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
      "title={t('settings.interaction_sounds')}",
      "title={t('settings.mute_background_audio')}",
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
    const providers = readFileSync(
      path.join(appRoot, 'src/renderer/shared/speech-providers.tsx'),
      'utf8',
    );
    expect(privacySource).toContain('<ProviderOptions');
    expect(providers).toContain('settings.speech.priority');
    expectSourceToContain(providers, 'bridge().speech.getProviders()');
    expectSourceToContain(providers, 'bridge().auth.updateSpeechProvider(id)');
    expect(privacySource).not.toContain('updateSpeechProvider');
  });

  it('隐私先说明直传，再分别披露实时识别、文件识别、写后学词和本机录音', () => {
    const order = ['overview', 'live', 'file', 'learning', 'local'].map((key) =>
      privacySource.indexOf(`t('settings.privacy.${key}')`),
    );

    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(privacySource).toContain('https://elevenlabs.io/privacy-policy');
    expect(privacySource).toContain('onPress={onOpenHistory}');
  });

  it('关于是只读页，版本与检查更新之后依次是版本说明、隐私政策、服务条款', () => {
    const order = [
      'title="版本"',
      'label={label()}',
      "open('/updates')",
      "open('/privacy')",
      "open('/terms')",
    ].map((token) => aboutSource.indexOf(token));

    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    // Only internal paths are stored. The language prefix is determined by localizedWebUrl based on the current interface language.
    // Writing fixed URLs will send English and Chinese users to Simplified Chinese websites (the localization rules).
    expect(aboutSource).toContain('window.open(localizedWebUrl(locale, path))');
    expect(aboutSource).not.toContain('https://pressay.ai');
    expect(aboutSource).not.toContain('查看产品更新');
    expect(aboutSource).not.toContain('Switch');
    expect(aboutSource).not.toContain('openOnboarding');
  });

  it('帮助分区依次提供使用引导、帮助中心与联系我们，版本说明仅在关于展示', () => {
    const order = [
      "title={t('help.setup_guide')}",
      'title="帮助中心"',
      "title={t('help.contact_us')}",
    ].map((token) => helpSource.indexOf(token));

    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(helpSource).toContain('bridge().windows.openOnboarding()');
    expect(helpSource).toContain("open('/help')");
    expect(helpSource).not.toContain("open('/contact')");
    expect(helpSource).toContain('<ContactDialog');
    expect(accountMenuSource).toContain('<ContactDialog');
    expect(accountMenuSource).toMatch(/\['help',[\s\S]*\['contact',[\s\S]*\['about',/u);
    expect(helpSource).not.toContain('/updates');
    expect(helpSource).toContain('window.open(localizedWebUrl(locale, path))');
  });

  it('隐私组说明数据处理，不摆事件与本地诊断开关', () => {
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
    // Keep the account upgrade primary while the sidebar uses a compact text link.
    expect(accountSource.match(/tone="upsell"/gu)).toHaveLength(1);
    expect(settingsControlsSource).toMatch(
      /tone === 'upsell' \|\| tone === 'update'\s*\? 'primary'/u,
    );
    expect(aboutSource).toContain("tone={ready ? 'update' : 'default'}");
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
