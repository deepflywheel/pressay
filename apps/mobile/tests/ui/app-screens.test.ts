import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  code,
  surfaceSources,
  mobileRoot,
} from '../support/mobile-source';

describe('移动端页面与设计组件', () => {
  it('额度回执两端共用一读档常量、单动作、零触觉', () => {
    const keyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');
    const android = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt',
    );
    // The receipt for entering the directory, which is the same as the read file, already has a constant access restriction. There is no corresponding entry for the quota receipt before this.
    expect(keyboard).toContain('quotaNoticeVisibleSeconds: TimeInterval = readVisibleSeconds');
    // Three readings suggest using the same constant, and no further inline operations should occur outside the closed set for 5 seconds.
    expect(keyboard).not.toMatch(/asyncAfter\(deadline: \.now\(\) \+ 5,/u);
    expect(android).toContain('QUOTA_NOTICE_VISIBLE_MS = 5_000L');
    // Do not increase height: Cover on top of the keyboard, with height equal to the keyboard's geometry, without changing the total height of the keyboard.
    expect(surfaceSources()).toContain('minHeight: NOTICE_HEIGHT');
    expect(android).toContain('tr(R.string.quota_backup_upgrade)');
    expect(android).toContain('if (quota) tr(R.string.quota_backup_upgrade) else null');
    // App Review 4.4: the iOS keyboard extension carries no upgrade or purchase prompt; quota notices only inform.
    expect(keyboard).not.toContain('quota_backup_upgrade');
    expect(keyboard).not.toContain('pressay://purchases');
    expect(keyboard).toContain('showNotice(.quota, text: quota.message, action: nil,');
  });

  it('三端慢速处理只有额度用尽时显示圆形警示图标', () => {
    const ios = code(read('ios/PressayKeyboard/KeyboardViewController.swift'));
    const android = code(
      read('android/app/src/main/java/com/deepflywheel/pressay/PressayKeyboardService.kt'),
    );
    const harmony = code(read('harmony/entry/src/main/ets/ime/ImeController.ts'));
    expectSourceToContain(
      ios,
      'showNotice(.quotaBackup, text: message, action: nil, seconds: nil, tone: quota ? "warning" : "info")',
    );
    expectSourceToContain(
      android,
      `showNotice(NoticeKind.QUOTA_BACKUP, message,
        if (quota) tr(R.string.quota_backup_upgrade) else null,
        visibleMs = null, tone = if (quota) "warning" else "info")`,
    );
    expectSourceToContain(
      harmony,
      "quota ? 'warning' : 'info', 'file-asr', quota ? this.upgradeAction() : null",
    );
    expectSourceToContain(ios, '"icon": notice.tone == "info" ? "none" : "alert"');
    expectSourceToContain(android, '.put("icon", if (it.tone == "info") "none" else "alert")');
    expectSourceToContain(harmony, "icon: current.tone === 'info' ? 'none' : 'alert'");
  });

  it('首页双列统计使用短单位，避免速度说明在窄卡片中重复换行', () => {
    const localizations = JSON.parse(read('src/ui/curated-localizations.json')) as Record<
      string,
      {
        en: string;
        zhHant: string;
      }
    >;

    expect(localizations['mobile.home.wpm']).toEqual({
      zhCN: '字 / 分钟',
      en: 'WPM',
      zhHant: '字 / 分鐘',
      provenance: 'curated',
    });
  });

  it('登录表单始终使用可滚动且能响应键盘的页面', () => {
    const authScreen = read('src/app/features/account/AuthScreen.tsx');
    const primitives = read('src/ui/primitives.tsx');

    expect(authScreen).not.toContain('scroll={false}');
    expect(primitives).not.toContain('scroll?: boolean');
    expect(primitives).toContain('automaticallyAdjustKeyboardInsets');
    expect(primitives).toContain('keyboardDismissMode="interactive"');
    expect(primitives).toContain('keyboardShouldPersistTaps="handled"');
    // Agreed. Evidence is recorded on the website according to the current legal version (handoff「Mobile Entrance»): The link can only open the language page on the website.
    // No additional text with a different date can exist within the app.
    expect(authScreen).toContain("openLegal('/terms')");
    expect(authScreen).toContain("openLegal('/privacy')");
    expect(authScreen).toContain('mobileRuntime.openUrl(localizedWebUrl(locale, path))');
    // The two legal links refer to the HeroUI Native LinkButton (the default screen reader role for TextLink), and the behavioral evidence is found in AuthScreen.test.tsx.
    expect(authScreen).toContain(
      '<TextLink label="服务条款" onPress={() => openLegal(\'/terms\')} size="sm" />',
    );
    expect(authScreen).toContain(
      '<TextLink label="隐私政策" onPress={() => openLegal(\'/privacy\')} size="sm" />',
    );
    expectSourceToContain(
      code(read('src/ui/primitives.tsx')),
      "export function TextLink({label, onPress, size, role = 'link',",
    );
    expect(existsSync(path.join(mobileRoot, 'src/ui/LegalDocumentModal.localized.tsx'))).toBe(
      false,
    );
  });

  it('移动端链接一律经 TextLink：HeroUI Native LinkButton、标签取 accent-soft-foreground、不加下划线', () => {
    const primitives = code(read('src/ui/primitives.tsx'));

    expect(primitives).toMatch(
      /<LinkButton\.Label\s+className="text-accent-soft-foreground"[^>]*>\s*\{text\}\s*<\/LinkButton\.Label>/u,
    );
    const appSources = (dir: string): string[] =>
      readdirSync(path.join(mobileRoot, dir), { withFileTypes: true }).flatMap((entry) => {
        const relative = `${dir}/${entry.name}`;
        if (entry.isDirectory())
          return ['src/keyboard', 'src/test-support'].includes(relative)
            ? []
            : appSources(relative);
        return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [relative] : [];
      });
    for (const file of appSources('src')) {
      const source = code(read(file));
      // Underlined text belongs solely to Typography.Prose's long body text; the host app does not have this type of text. The only part that uses LinkButton directly is TextLink itself.
      expect(source, file).not.toContain('textDecorationLine');
      if (file !== 'src/ui/primitives.tsx') expect(source, file).not.toMatch(/<LinkButton\b/u);
    }
  });

  it.each(['backdrop.webp', 'backdrop-dark.webp'])(
    '基础背景 %s 随包分发，与产品共享素材逐字节一致，离线不依赖官网',
    (name) => {
      const mobile = readFileSync(path.join(mobileRoot, `src/assets/${name}`));
      const shared = readFileSync(path.join(mobileRoot, `../../packages/assets/backdrops/${name}`));

      expect(mobile.equals(shared)).toBe(true);
    },
  );

  it.each([
    ['ridge-footer', 1179, 900, 'y'],
    ['ridge-hero', 1179, 600, 'y'],
    ['shore-card', 1080, 402, 'x'],
  ] as const)(
    '移动端 %s 使用实际随包风景，淡出边缘透出当前主题底色',
    async (name, width, height, axis) => {
      const landscape = read('src/ui/Landscape.tsx');
      expect(landscape).toContain(`../assets/${name}.png`);
      const { data, info } = await sharp(path.join(mobileRoot, 'src/assets', name + '.png'))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info).toMatchObject({ width, height, channels: 4 });
      const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3]!;
      expect(alpha(0, 0)).toBe(0);
      expect(alpha(Math.floor(width * 0.95), Math.floor(height * 0.72))).toBeGreaterThan(140);
      if (name === 'ridge-hero') expect(alpha(0, height - 1)).toBe(0);
      if (axis === 'x') expect(alpha(0, height - 1)).toBe(0);
      expect(landscape).toContain("useColorScheme() === 'dark'");
      expect(landscape).toContain('dark ? 0.42 : 0.72');
      expectSourceToContain(landscape, "image: {width: '100%', height: '100%'}");
      expect(landscape).toContain('pointerEvents="none"');
      expect(read('src/app/features/account/AuthScreen.tsx')).toContain('<Screen backdrop');
      expect(read('src/ui/primitives.tsx')).toContain('<Landscape');
      expect(read('src/app/features/home/HomeScreen.tsx')).toContain('scene="shore"');
      expect(read('src/app/features/settings/AboutScreen.tsx')).toContain('scene="hero"');
    },
  );

  it('首页消费服务端档位并把明确确认写回设备状态', () => {
    const home = read('src/app/features/home/HomeScreen.tsx');
    const provider = read('src/app/AppProvider.tsx');

    expect(home).toContain(
      'activeQuotaNotice(quota, state.ownerId, state.device.quotaNoticeAcknowledgment)',
    );
    expect(home).toContain('quotaNoticeAcknowledgment: acknowledgeQuotaNotice(quotaNotice)');
    expect(home).toContain("quota.noticeLevel === 'exhausted'");
    // The old protocol still uses the progress bar color to distinguish between blocked levels. When the real-time quota is exhausted, the card displays instructions on continued use and a reset time.
    expect(home).toContain("quota.noticeLevel === 'low'");
    expect(home).toMatch(
      /<Progress\s+tint=\{\s*realtime\s*\?\s*undefined\s*:\s*quota\.noticeLevel === 'exhausted'/u,
    );
    expect(home).toContain('stats?.quota');
    expectSourceToContain(home, 'Math.min(quota.wordsUsedThisPeriod, quota.wordsLimitPerPeriod)');
    expect(home).toContain("'mobile.quota.realtime_exhausted'");
    expect(home).toContain("'mobile.quota.realtime_reset'");
    expect(home).not.toMatch(/tint=\{[\s\S]{0,160}theme\.brand/u);
    expect(home).not.toContain('quotaRatio >= 1');
    expect(home).not.toMatch(
      /wordsUsedThisPeriod\s*\/\s*wordsLimitPerPeriod[\s\S]{0,120}(?:exhausted|low)/u,
    );
    expect(provider).toContain('mobileRuntime.onKeyboardQuotaNoticeAck');
    expect(provider).toContain('const quotaBeforePromise = refreshStats().then(');
    expect(provider).not.toContain('const quotaLevelBefore = statsRef.current?.quota.noticeLevel');
    expect(provider).toContain('keyboardResultDeliveries.current.stage({');
    expectSourceToContain(
      provider,
      'persistExact: (refinedText) => mobileRuntime.completeKeyboardVoiceRequest',
    );
    expect(provider).toContain('await attemptKeyboardResultDelivery(event.requestId)');
    expect(provider).not.toContain('successfulTerminalProduced');
    expect(provider).toContain('Never overwrite the text with an empty failure result');
    expect(provider).toContain('mobileRuntime.presentKeyboardQuotaNotice({');
    expect(provider).toContain('quotaNoticeAcknowledgmentFromCommand');
    expect(provider).toContain('await enqueueRequiredWrite(LOCAL_FILE.device');
    expect(provider).toContain(
      'await mobileRuntime.completeKeyboardQuotaNoticeAck(event.commandId)',
    );
  });

  it('展示服务端权益，首页升级与账户套餐均接入真实购买页面', () => {
    const home = read('src/app/features/home/HomeScreen.tsx');
    const account = read('src/app/features/account/AccountScreen.tsx');
    const settings = read('src/app/features/account/AccountSettingsScreen.tsx');
    const combined = `${home}\n${account}\n${settings}`;

    expectSourceToContain(home, "stats?.entitlement.source === 'pro' ? 'Pro' : 'Free'");
    expectSourceToContain(
      home,
      "translate(locale, 'mobile.quota.compat_title', {plan: entitlementLabel})",
    );
    expectSourceToContain(home, '额度每周一自动重置');
    expectSourceToContain(home, "translate(locale, '字')");
    expect(home).not.toContain('style={styles.usageUnit}> 字');
    expect(account).toContain("stats?.entitlement.source === 'pro'");
    expect(account).toContain('badge={<EntitlementBadge pro={pro} />}');
    expect(combined).not.toContain('Early Access');
    expect(settings).toContain('title="mobile.account.plan"');
    expect(settings).toContain('<EntitlementBadge pro={pro} />');
    expectSourceToContain(
      home,
      'label={realtime ? "mobile.quota.upgrade_pro" : "mobile.home.upgrade"} onPress={',
    );
    // HarmonyOS has no store channel: Upgrade Pro opens the website's pricing page; other platforms open purchases.
    expectSourceToContain(home, "mobileRuntime .openUrl(localizedWebUrl(locale, '/pricing'))");
    expectSourceToContain(home, ': onUpgrade');
    expectSourceToContain(home, "stats?.entitlement.source === 'free'");
    expect(combined).not.toContain('升级以获得无限字数');
    expect(combined).not.toContain('免费额度按周重置；升级后不再限制字数。');
  });

  it('移动端 Pro 使用跟随主题的中性 HeroUI Chip，选中记号是 HeroUI 单选与复选组件', () => {
    const theme = code(read('src/ui/theme.ts'));
    const primitives = code(read('src/ui/primitives.tsx'));
    const selectedSurfaces = [
      primitives,
      read('src/app/features/settings/SettingsScreen.tsx'),
      read('src/app/features/history/HistoryScreen.tsx'),
      read('src/app/features/onboarding/OnboardingScreen.tsx'),
      read('src/app/features/account/PrivacyConsentScreen.tsx'),
      read('src/app/features/onboarding/KeyboardReturnScreen.tsx'),
    ]
      .map(code)
      .join('\n');

    // The accent in HeroUI has the same brightness value, and there are no more readability categories based on brightness; only the semantic name of HeroUI remains in the theme.
    expect(theme).not.toMatch(/brand|ink\b|onInk|signal|positive/u);
    expectSourceToContain(
      primitives,
      '<Chip color="default" size="sm" style={[styles.entitlement, pro && styles.entitlementPro]} variant="secondary">',
    );
    expectSourceToContain(primitives, 'entitlementPro: {backgroundColor: theme.foreground}');
    expectSourceToContain(primitives, "pro ? 'Pro' : 'Free'");
    expectSourceToContain(primitives, 'pro ? {color: theme.surface} : undefined');
    // The selected items are directly handled using HeroUI's single and multiple selection components (highlighted in blue, following HeroUI's theme). No custom drawing of soft backgrounds or checkboxes is required.
    expectSourceToContain(
      primitives,
      "<RadioGroup\n        className={inSheet ? 'gap-0' : undefined}\n        isDisabled={disabled}\n        onValueChange={(next) => onChange(next as TValue)}",
    );
    expectSourceToContain(primitives, '<Radio />');
    expectSourceToContain(primitives, '<ControlField.Indicator variant="checkbox">');
    // HarmonyOS draws the static tick (the animated stroke does not render under React Native for OpenHarmony).
    expectSourceToContain(
      primitives,
      "<Checkbox animation={IS_HARMONY ? 'disable-all' : undefined} variant={inSheet ? 'secondary' : 'primary'} />",
    );
    // Composite Photo: HeroUI Native Official Example: Default md for buttons, fields in panels, single selection and multiple selection as secondary options.
    // On the right side of the panel header is BottomSheet.Close.
    expectSourceToContain(primitives, "size={size ?? 'md'}");
    expectSourceToContain(primitives, "variant={inSheet ? 'secondary' : 'primary'}\n    />");
    expectSourceToContain(primitives, "variant={inSheet ? 'secondary' : 'primary'}>");
    // The close button is disabled with the close lock of the panel (feedback sending in progress, feedback「delivery」).
    expectSourceToContain(
      primitives,
      "<BottomSheet.Close accessibilityLabel={translate(locale, '关闭')} isDisabled={!dismissible} />",
    );
    expect(primitives).not.toContain('label="完成"');
    expect(primitives).not.toMatch(/accentSoft|name="check"/u);
    expect(selectedSurfaces).not.toMatch(/theme\.(?:brand\w*|ink|onInk|signal\w*|positive\w*)\b/u);
  });

  it('主 App 的面板、菜单、对话框与提示都是 HeroUI 组件，不再经系统 Modal 与系统 Alert 呈现（产品宪法「设计语言」「设计骨架」）', () => {
    const appSources = (dir: string): string[] =>
      readdirSync(path.join(mobileRoot, dir), { withFileTypes: true }).flatMap((entry) => {
        const relative = `${dir}/${entry.name}`;
        if (entry.isDirectory())
          return ['src/keyboard', 'src/test-support'].includes(relative)
            ? []
            : appSources(relative);
        return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [relative] : [];
      });
    for (const file of appSources('src')) {
      const source = code(read(file));
      expect(source, file).not.toMatch(/<Modal\b|\bAlert\.alert\(/u);
      // Native controls are not included in the host app; `type TextInput` is only used to indicate the reference type for the HeroUI input boxes.
      expect(source, file).not.toMatch(
        /import \{[^}]*(?<!type )\b(?:Modal|Alert|Switch|TextInput|ActivityIndicator)\b[^}]*\} from 'react-native'/u,
      );
    }
    const primitives = code(read('src/ui/primitives.tsx'));

    expect(primitives).toMatch(/<BottomSheet\s+ref=\{sheet\}/u);
    expectSourceToContain(
      primitives,
      '<Menu isOpen={visible} onOpenChange={(open) => { if (!open) onClose(); }} presentation="bottom-sheet">',
    );
    // The prompts and menus in HeroUI are arranged within a secure area, with a secure area context at the base; the hosts for prompts and dialog boxes are only attached once at the base.
    const router = code(read('src/app/App.tsx'));

    expect(router).toContain('<SafeAreaProvider>');
    // The HeroUI pop-up is rendered through Portal within the HeroUINativeProvider host. The App context (interface language) must be wrapped outside of it.
    // Otherwise, the text in panels, menus, and dialog boxes will not be translated into the interface language and will remain in English (discovered during real-world testing on the simulator on October 19, 2026).
    expect(router.indexOf('<AppProvider>')).toBeGreaterThan(-1);
    expect(router.indexOf('<AppProvider>')).toBeLessThan(router.indexOf('<HeroUINativeProvider>'));
    expect(router).toContain('<ToastHost />');
    expect(router).toContain('<AlertHost />');
    expectSourceToContain(code(read('src/ui/Toast.tsx')), 'const { toast } = useToast();');
    expectSourceToContain(code(read('src/ui/AlertDialog.tsx')), '<Dialog isOpen={open}');
  });

  it('首页两张卡照官方卡片：Card.Title、标题下不插分隔线，桌面卡唯一动作是 sm 主按钮「查看官网」，去留选择是底部菜单', () => {
    const home = code(read('src/app/features/home/HomeScreen.tsx'));
    const websiteButton = home.slice(
      home.indexOf('label="mobile.home.visit_website"'),
      home.indexOf('/>', home.indexOf('label="mobile.home.visit_website"')),
    );

    expectSourceToContain(websiteButton, 'size="sm"');
    // No variants written, as the default primary of HeroUI: the only action for desktop cards is no longer a separate gray tertiary.
    expect(websiteButton).toContain('trailingIcon=');
    expect(websiteButton).toContain('name="arrow-up-right"');
    expect(websiteButton).not.toContain('variant=');
    // Don't know which desktop platform the user wants on the mobile device: instead of copying and downloading the link, open the website homepage in the system browser in the current language.
    expectSourceToContain(websiteButton, 'mobileRuntime.openUrl(localizedWebUrl(locale))');
    expect(websiteButton).not.toContain('copyText');
    expect(websiteButton).not.toContain('showAlert(');
    expect(home).not.toContain('复制下载链接');
    const desktopMenu = home.slice(
      home.indexOf('<MenuSheet'),
      home.indexOf('visible={desktopMenuOpen}'),
    );

    expectSourceToContain(desktopMenu, "{ key: 'snooze', label: '稍后提醒'");
    expectSourceToContain(desktopMenu, "{ key: 'dismiss', label: '不再显示'");
    expect(desktopMenu).toContain('label="在桌面上使用 Pressay"');
    // Both only retract the cards without destroying anything, do not take danger.
    expect(desktopMenu).not.toContain('danger');
    expect(home).not.toContain("style: 'destructive'");
    expect(home).toContain('<HeroCard.Title style={styles.usageTitle}>');
    expectSourceToContain(
      home,
      "<HeroCard.Title style={styles.desktopTitle}>{translate(locale, '在桌面上使用 Pressay')}</HeroCard.Title>",
    );
    expect(home).not.toMatch(/<Separator\b/u);
    // The checkmark for success prompts is of the same color as the title (the icon used in the official Toast example is success-soft-foreground).
    expect(code(read('src/ui/Toast.tsx'))).toContain(
      "const iconColor = useThemeColor('success-soft-foreground');",
    );
  });

  it('secondary 只给紧挨主动作的次动作，行内破坏性入口取 danger-soft', () => {
    // In the entire app, there are no separate secondary buttons for individual operations: no secondary elements are defined from `<Button` to `/>`.
    const screens = readdirSync(path.join(mobileRoot, 'src/app/features'), {
      recursive: true,
      encoding: 'utf8',
    }).filter((name) => /\.tsx$/u.test(name) && !/\.test\.tsx$/u.test(name));
    const dictionary = 'src/app/features/dictionary/DictionaryScreen.tsx';
    for (const file of screens) {
      const name = 'src/app/features/' + file;
      const source = code(read(name));
      for (const element of source
        .split('<Button')
        .slice(1)
        .map((chunk) => chunk.slice(0, chunk.indexOf('/>')))) {
        expect(element, name).not.toContain('variant="secondary"');
      }
    }

    expectSourceToContain(
      code(read(dictionary)),
      `<HeroButton accessibilityLabel={translate(locale, 'mobile.dictionary.add')} isIconOnly onPress={openAdding} size="lg" style={styles.fab}>`,
    );
    expect(code(read(dictionary))).toContain('name="plus"');
    const onboarding = code(read('src/app/features/onboarding/OnboardingScreen.tsx'));
    const picker = onboarding.slice(onboarding.indexOf('label="选择常用语言"'));

    expect(picker.slice(0, picker.indexOf('/>'))).toContain('variant="tertiary"');
    expect(code(read('src/ui/AlertDialog.tsx'))).not.toContain("'secondary'");
    // Swipe left to delete and edit states remove destructive entries within the list row: danger-soft; the executed danger is only shown in a confirmation dialog box.
    const swipe = code(read('src/ui/SwipeRow.tsx'));

    expect(swipe).toContain("if (emphasis === 'danger') return 'danger-soft';");
    expect(swipe).not.toContain("return 'danger';");
    const keyboards = code(read('src/app/features/settings/KeyboardsScreen.tsx'));
    const remove = keyboards.slice(
      keyboards.indexOf("accessibilityLabel={translate(locale, '移除')}"),
      keyboards.indexOf('name="remove"'),
    );

    expect(remove).toContain('variant="danger-soft"');
  });
});
