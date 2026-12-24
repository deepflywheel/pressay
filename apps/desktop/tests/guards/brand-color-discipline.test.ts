import { expectSourceToContain } from '../../../../tests/support/source-matching';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = (relativePath: string): string =>
  readFileSync(path.join(appRoot, relativePath), 'utf8');

const home = source('src/renderer/hub/pages/home-page.tsx');
const sidebarQuota = source('src/renderer/hub/sidebar-quota.tsx');
const quotaStyles = source('src/renderer/hub/sidebar-quota.css');
const dataStyles = source('src/renderer/hub/pages/page-layout.css');
const homeStyles = source('src/renderer/hub/pages/home-page.css');
const history = source('src/renderer/hub/pages/history/history-page.tsx');
const dictionary = source('src/renderer/hub/pages/dictionary/dictionary-page.tsx');
const account = source('src/renderer/hub/settings/account-pane.tsx');
const controls = source('src/renderer/hub/settings/controls.tsx');
const settings = source('src/renderer/hub/settings/dialog.tsx');
const navButton = source('src/renderer/hub/nav-button.tsx');
const planBadge = source('src/renderer/hub/plan-badge.tsx');
const settingRow = source('src/renderer/hub/settings/setting-row.tsx');
const inlineKeys = source('src/renderer/shared/shortcut-keys.tsx');
const theme = source('src/renderer/shared/theme.css');
const onboardingShellCss = source('src/renderer/shared/onboarding-shell.css');
const practiceGuide = source('src/renderer/onboarding/practice-guide.tsx');
const keyboardMap = source('src/renderer/onboarding/keyboard-map.tsx');
const overlay = source('src/renderer/shared/overlay.css');
const alertBubble = source('src/renderer/shared/alert-bubble.tsx');

/**
 * Only interactive colors may be remapped to the client foreground and surface.
 * Use foreground and surface for primary actions. Reserve accent for focus, selection and transient confirmations.
 * The floating surface only accepts the `float-*` family.
 */
describe('HeroUI 语义色纪律', () => {
  it('maps only interactive tokens to neutral colors and follows the host appearance', () => {
    expect(theme).not.toContain('@theme');
    expect(theme.match(/--(?:accent(?:-foreground)?|focus)\s*:[^;]+;/gu)).toEqual([
      '--accent: var(--foreground);',
      '--accent-foreground: var(--surface);',
      '--focus: var(--foreground);',
    ]);
    expect(theme).not.toMatch(
      /--(?:background|foreground|surface|default|muted|border|font-sans|font-serif)\s*:/u,
    );
    for (const css of [theme, onboardingShellCss, overlay]) {
      expect(css).not.toMatch(/@media\s*\(prefers-color-scheme/u);
    }
    for (const css of [theme, onboardingShellCss, overlay]) {
      expect(css).not.toMatch(/serif|Songti|Georgia/u);
    }
  });

  it('主要按钮随深浅主题反转，使用前景和表面语义色', () => {
    expectSourceToContain(
      theme,
      '.button--primary { background: var(--foreground); color: var(--surface); }',
    );
    for (const css of [dataStyles, homeStyles, quotaStyles]) {
      expect(css).not.toMatch(
        /--(?:background|foreground|accent|surface|default|muted|border|focus)\s*:/u,
      );
      // Mask alpha stops are opacity values and do not paint the interface.
      const paint = css.replace(/mask-image:[^;]+;/gu, '');
      expect(paint).not.toMatch(/#[\da-f]{3,8}\b|rgba?\(|@media\s*\(prefers-color-scheme/iu);
    }
  });

  it('Pro 与 Free 使用轻量徽标，升级入口是中性文字链接，权限提醒取警示', () => {
    expect(planBadge).toContain('export function ProBadge()');
    // The package logo is only next to the wordmark: the quota card no longer repeats the package name.
    expect(planBadge).toContain('<Chip data-plan="pro" color="accent" variant="soft"');
    expect(planBadge).toContain('<Chip data-plan="free" color="default" variant="soft"');
    expect(sidebarQuota).toContain("<PlanBadge pro={auth.entitlement?.source === 'pro'} />");
    expect(sidebarQuota.slice(sidebarQuota.indexOf('export function SidebarQuota'))).not.toMatch(
      /PlanBadge|ProBadge|>Free</u,
    );
    // The upgrade link remains subordinate to actions on the current page.
    const quotaCard = sidebarQuota.slice(sidebarQuota.indexOf('export function SidebarQuota'));

    expectSourceToContain(quotaCard, '<Button variant="ghost" size="sm" className="quota-upgrade"');
    expectSourceToContain(quotaCard, "{t('quota.upgrade_pro')}<ArrowUpRightIcon size={15} />");
    expect(quotaCard).not.toMatch(/variant="primary"|fullWidth/u);
    expectSourceToContain(
      quotaStyles,
      '.sidebar-quota .meter__fill { background: var(--foreground); }',
    );
    expect(quotaStyles).toMatch(
      /\.quota-upgrade\s*\{[^}]*background: transparent;[^}]*color: var\(--foreground\);/u,
    );
    expect(quotaCard).not.toMatch(/variant="secondary"|bg-accent\b/u);
    expect(home).not.toMatch(/variant="primary"/u);
    expectSourceToContain(account, '<ProBadge />{PLAN_LABEL.pro}');
    // Settings keeps the explicit upsell tone for the subscription row.
    expectSourceToContain(account, 'tone="upsell"');
    expect(account).not.toContain('tone="primary"');

    const permissionNotice = home.slice(home.indexOf('function PermissionNotice'));

    expect(permissionNotice).toContain('<Alert status="warning"');
    expect(permissionNotice).not.toContain('danger');
    // The recovery action in the warning bar is a weighted parallel sm tertiary (HeroUI Alert example); the secondary aspect is similar to disabled, not independently responsible for operations.
    expect(permissionNotice.match(/<Button\s+size="sm"\s+variant="tertiary"/gu)).toHaveLength(3);
    for (const file of [
      'src/renderer/hub/pages/home-page.tsx',
      'src/renderer/shared/admission-gate.tsx',
      'src/renderer/hub/settings/controls.tsx',
    ]) {
      expect(source(file)).not.toMatch(/<Button\b[^>]*variant="secondary"/u);
    }
    // The recovery action in the failure prompt bar is the sm button with the same status color as the prompt bar.
    expect(source('src/renderer/onboarding/permissions-step.tsx')).toContain(
      '<Button variant="danger" size="sm"',
    );
  });

  it('历史复制成功只在瞬时回执取强调蓝，失败标签始终取 muted 且不增加红面', () => {
    const historyRow = history.slice(
      history.indexOf('function HistoryRow'),
      history.indexOf('function HistorySkeleton'),
    );
    // In static conditions, the copy is the foreground of the ghost icon button, with a prominent blue color only during successful moments.
    expectSourceToContain(historyRow, "className={copied ? 'text-accent' : undefined}");
    expect(historyRow.match(/text-accent/gu)).toHaveLength(1);
    // Within the line, keep "ghost" as the name; in the menu, "Delete Transcription" should be changed to "Danger". The actual destruction still requires confirmation by "Danger"; there is no separate button for deletion within the line.
    expectSourceToContain(
      historyRow,
      "<MoreMenuItem icon={<TrashIcon />} danger onSelect={onRemove}>{t('history.delete_transcript')}</MoreMenuItem>",
    );
    expectSourceToContain(historyRow, '<MoreMenu label={t(\'action.more\')} variant="ghost"');
    expect(historyRow).not.toContain('danger-soft');
    expect(source('src/renderer/hub/pages/history/confirm-dialog.tsx')).toContain(
      "variant={destructive ? 'danger' : 'primary'}",
    );
    expectSourceToContain(historyRow, 'mr-1.5 text-muted');
    expect(historyRow).not.toMatch(/(?:text|bg|border)-(?:danger|warning)/u);
  });

  it('退出确认照 HeroUI AlertDialog「Sign out」：非销毁的离开取 accent 状态图标与 primary 确认，不取 danger', () => {
    const signOut = source('src/renderer/hub/settings/sign-out-dialog.tsx');

    expect(signOut).toContain("icon={{ status: 'accent' }}");
    expect(signOut).toContain('<Button autoFocus variant="tertiary" onPress={onClose}>');
    expect(signOut).not.toMatch(/danger|variant="secondary"/u);
  });

  it('问卷选中照 HeroUI RadioGroup 官方卡片：accent 边配 accent-soft 底，白底卡片保留单选圆点', () => {
    const other = source('src/renderer/onboarding/survey-other.tsx');
    const choice = other.slice(
      other.indexOf('export const SURVEY_CHOICE_CLASS'),
      other.indexOf('].join'),
    );

    expect(choice).toContain('rounded-xl border border-transparent bg-surface');
    expect(choice).toContain(
      'data-[selected=true]:border-accent data-[selected=true]:bg-accent-soft',
    );
    // Emphasized blue with no text color or opacity modification: The light background is derived from HeroUI's semantic style accent-soft.
    expect(choice).not.toMatch(/accent\/\d|#[0-9a-f]{3,6}/iu);
    expect(onboardingShellCss).not.toContain('.onboarding-survey-choice');
    for (const file of [
      'src/renderer/onboarding/survey-step.tsx',
      'src/renderer/onboarding/survey-other.tsx',
    ]) {
      expect(source(file)).toContain('<Radio.Control>');
      expect(source(file)).toContain('<Radio.Indicator />');
    }
  });

  it('导航的「当前所在」是中性 default 底，不着强调蓝，侧栏与设置弹窗同一份', () => {
    // According to HeroUI Pro sidebar: The navigation position is not something the user has confirmed, emphasizing the blue color for active actions.
    expect(navButton).toContain("current ? 'bg-default font-semibold' : 'font-medium'");
    expect(navButton).not.toMatch(/(?:bg|text|border)-accent/u);
    expect(settings).toContain('<NavButton');
    expect(source('src/renderer/hub/main.tsx')).toContain('<NavButton');
  });

  it('非 HeroUI 元素消费同一枚 focus 焦点环，设置控件不自绘开关', () => {
    expect(theme).toContain('outline: 2px solid var(--focus)');
    expect(theme).toContain('outline-offset: 2px');
    expect(controls).not.toContain('outline-none');

    const switchSource = settingRow.slice(
      settingRow.indexOf('export function Switch'),
      settingRow.indexOf('export function SettingRow'),
    );

    expect(switchSource).toContain('<HeroSwitch');
    expect(switchSource).not.toMatch(/outline(?:-none|\s*:)|role="switch"/u);
  });

  it('引导进度取中性前景色，操作提示是中性默认卡片，键帽按物理按下与行内回看分工', () => {
    const navigation = source('src/renderer/shared/onboarding-shell.tsx');
    const header = navigation.slice(0, navigation.indexOf('export function OnboardingSplit'));
    // Use HeroUI ProgressBar with a semantic foreground fill.
    expect(header).toContain('<ProgressBar');
    expect(header).toContain('<ProgressBar.Fill className="rounded-none bg-foreground" />');
    expect(header).not.toMatch(/\bbg-accent\b/u);
    expect(header).not.toMatch(/(?:text|bg|border)-(?:danger|warning|success)/u);
    expect(practiceGuide).not.toContain('linear-gradient');
    // The prompt card is placed directly on the background, using the default HeroUI cards.
    expectSourceToContain(practiceGuide, '<Card data-testid="onboarding-practice-guide"');
    expect(practiceGuide).not.toMatch(/variant="(?:secondary|tertiary)"/u);
    expect(practiceGuide).not.toContain('bg-accent');
    expect(practiceGuide).not.toContain('Waveform');

    // The physical keyboard diagram shows that the key that is pressed is emphasized with a solid fill and a border; the keycaps within the row only use the accent-soft style.
    expect(keyboardMap).toContain(
      'border-accent bg-accent text-accent-foreground shadow-[0_0_0_4px_var(--accent-soft)]',
    );
    expect(inlineKeys).toContain("active ? 'bg-accent-soft text-accent-soft-foreground'");
    expect(inlineKeys).not.toMatch(/\bbg-accent\b(?!-)/u);
  });

  it('词典两枚来源记号都取 muted，来源只靠图形区分', () => {
    // Automatically added words are learned by machines, and manually added words have not been confirmed by anyone, so they are not emphasized in blue.
    expect(dictionary).toContain('<SparkleIcon size={size} className="shrink-0 text-muted" />');
    expect(dictionary).toContain('<PencilIcon size={size} className="shrink-0 text-muted" />');
    const icons = source('src/renderer/shared/icons.tsx');
    expect(icons).toContain("import sparkles from '@iconify-icons/gravity-ui/sparkles';");
    expect(icons).toContain('export const SparkleIcon = gravityIcon(sparkles);');
    expect(dataStyles).not.toMatch(/(?:--success|--accent|fill:|stroke:)/u);
    expect(dictionary).not.toContain('dictionary-source-learned');
    expect(dictionary).not.toContain('dictionary-source-manual');
    expect(dictionary).not.toMatch(/(?:bg|text|border)-(?:accent|success)\b/u);
  });

  it('首页收益与模式示意只用前景色与中性卡片，不着强调蓝', () => {
    const insights = home.slice(
      home.indexOf('function InsightCard'),
      home.indexOf('function permissionsReady'),
    );

    expect(insights).not.toContain('accent');
    expect(insights).not.toContain('GAUGE_ARC');
    expect(insights).toContain('home-number tabular-nums');
    expect(insights).toContain('text-muted');
    expect(home).toContain('home-title text-balance text-foreground');
    expect(home).toContain('className="home-mode"');
    expect(homeStyles).not.toContain('var(--accent');
  });

  it('keeps the pressed confirmation legible on the fixed dark surface', () => {
    expect(overlay).toContain('--cmp-text-secondary: var(--muted)');
    for (const token of [
      'shadow-near',
      'shadow-far',
      'wave',
      'content-secondary',
      'progress',
      'duration',
      'button-hover',
    ]) {
      expect(overlay).toContain(`var(--float-alpha-${token})`);
    }

    expect(overlay).not.toMatch(/#[\da-f]{3,8}\b|rgba?\(/iu);
    expect(overlay).toContain('var(--color-float-shadow)');
    const pressed = overlay.slice(
      overlay.indexOf(".cmp-capsule-button[data-edge='trailing']:active"),
    );

    expect(pressed.slice(0, pressed.indexOf('}'))).toContain('background: var(--color-float)');
    expect(overlay).not.toContain('var(--accent');
  });

  it('通知窗保持悬浮材质，以四档状态图标表达语义，不借品牌强调蓝', () => {
    const notice = overlay.slice(
      overlay.indexOf('.cmp-notice {'),
      overlay.indexOf('/*\n * 通知的入场'),
    );

    expectSourceToContain(notice, 'background: var(--color-float)');
    expectSourceToContain(notice, 'color: var(--color-float-foreground)');
    for (const level of ['success', 'warning', 'danger']) {
      expectSourceToContain(
        notice,
        `.cmp-notice-icon[data-level='${level}'] { color: var(--color-float-${level}); }`,
      );
    }

    expect(notice).not.toMatch(/var\(--accent/u);
    expect(alertBubble).toContain('className="cmp-notice-icon"');
    expect(alertBubble).not.toMatch(
      /\bbg-(?:surface|background|overlay|success|warning|danger|accent)\b/u,
    );
    expect(alertBubble).not.toMatch(/\bborder-border\b/u);
  });
});
