import { describe, expect, it } from 'vitest';

import { pick } from '../../src/content/locale-copy';
import { LOGIN_META, LOGIN_PAGE } from '../../src/content/login';

import { LOCALES, pageHtml, read, readBuild, renders } from '../support/site';

/**
 * Boundary of public website and account authentication.
 *
 * The login page previously used the handwritten Simplified Chinese page `src/pages/zh-hans/login/index.astro` and a component shared by English and Traditional Chinese,
 * Guard the read-only version of that file. After the three-language refactoring, only `components/localized-login-page.astro` remains as an implementation.
 * The three languages follow the same rendering path, therefore the guard is changed to: Implement the discipline reading component source code, and the visible behavior is based on the three-language reading output.
 *
 * The login page text has been moved to `src/content/login.ts`, so the text assertions now retrieve values from the module instead of reading the component source code literals.
 * Reading the source code only proves that "this line of code exists in the file", while getting the value proves that "this field on this page is indeed that one".
 */
/** Login Page = Astro Page + HeroUI Login Process Interaction Island + Process Rules Module. */
const loginComponent = [
  read('src/components/localized-login-page.astro'),
  read('src/react/login-flow.tsx'),
].join('\n');
const baseLayout = read('src/layouts/base.astro');
const loginRules = read('src/lib/login-flow.ts');
const loginSource = [loginComponent, baseLayout, loginRules].join('\n');
const robotsSource = read('src/pages/robots.txt.ts');

const REMOVED_LOGIN_NOTICE = {
  'zh-CN': '浏览官网、下载 Pressay 都无需登录。',
  'en-US': 'You can browse the site and download Pressay without signing in.',
  'zh-TW': '瀏覽官網、下載 Pressay 都無需登入。',
} as const;

/** "Email one-time verification code login" should appear in the page description on the login page. */
const EMAIL_OTP_SIGN_IN = {
  'zh-CN': '使用邮箱一次性验证码登录',
  'en-US': 'with a one-time email code',
  'zh-TW': '使用信箱一次性驗證碼登入',
} as const;

describe('公开官网与账户鉴权', () => {
  it('登录页只负责账户 Session，公开产品介绍不要求登录', () => {
    // The first screen features centered cards: two entries are arranged in the order of google, with Google listed first and email listed after.
    expect(loginComponent.indexOf('data-send')).toBeLessThan(loginComponent.indexOf('data-google'));
    // Endpoints only retrieve from the contract package, no manual paths are written on the page.
    expect(loginSource).toContain('CREATE_BROWSER_EMAIL_OTP_CHALLENGE_ENDPOINT');
    expect(loginSource).toContain('CREATE_WEBSITE_SESSION_ENDPOINT');
    expect(loginSource).toContain('GET_WEBSITE_SESSION_ENDPOINT');
    expect(loginSource).not.toContain('content: "P";');
    // The beta invitation system has been abandoned: the website is a public product platform, and any use of the term "invited" is a historical remnant that contradicts the current situation.
    expect(loginSource).not.toContain('受邀');
    expect(loginSource).not.toContain('邀请制');
    expect(loginSource).not.toContain('邀請制');
    // Conversations are only stored in HttpOnly Cookies; the only localStorage in the layout is for language preferences, and the key names are fixed and used for auditing purposes.
    expect(loginSource.match(/localStorage\.\w+\(/gu)).toEqual(['localStorage.setItem(']);
    expect(loginSource).toContain('storageKey: LOCALE_STORAGE_KEY');
    // The page may read and clear tab state. Only the rules module may update
    // the existing handoff context with the non-credential login receipt.
    const pageSource = [loginComponent, baseLayout].join('\n');
    expect(new Set(pageSource.match(/sessionStorage\.\w+\(/gu))).toEqual(
      new Set(['sessionStorage.getItem(', 'sessionStorage.removeItem(']),
    );
    expect(loginRules).toContain("DESKTOP_LOGIN_KEY = 'pressay.desktop-login'");
    const calls = [...loginRules.matchAll(/sessionStorage\.(\w+)\(\s*([^,)]*)/gu)];
    expect(
      calls.filter(([, method]) => method !== 'getItem').map(([, method, key]) => [method, key]),
    ).toEqual([['setItem', 'DESKTOP_LOGIN_KEY']]);
    expect(loginRules.match(/storage\.setItem\([^)]+\)/gu)).toEqual([
      'storage.setItem(LOGIN_NEXT_KEY, next)',
    ]);
    expect(loginSource).toContain('rememberNext(sessionStorage, nextFromQuery)');
    expect(loginSource).toContain("LOGIN_NEXT_KEY = 'pressay.login-next'");
    expect([...loginSource.matchAll(/forget\('([\w.-]+)'\)/gu)].map((match) => match[1])).toEqual([
      'pressay.google',
      'pressay.apple',
    ]);
    expect(loginSource).not.toContain('accessToken');
  });

  it('三语下载页和登录页均不显示免登录说明，登录页直接提供邮箱验证码', () => {
    for (const { locale, prefix } of LOCALES) {
      const notice = REMOVED_LOGIN_NOTICE[locale];
      const otp = EMAIL_OTP_SIGN_IN[locale];
      const intro = pick(locale, LOGIN_PAGE.intro);
      const description = pick(locale, LOGIN_META.description);
      expect(description, `${locale} 登录页描述缺邮箱验证码说明`).toContain(otp);
      // Re-verification shows that all three languages are indeed rendered properly: `pick` appears only once in the source code, which does not prove that all three languages can be rendered.
      const html = pageHtml(prefix, 'login');
      expect(pageHtml(prefix, 'download')).not.toContain(notice);
      expect(html).not.toContain(notice);
      expect(renders(html, intro), `${prefix} 登录页没渲染出完整导语`).toBe(true);
      expect(renders(html, pick(locale, LOGIN_PAGE.heading)), `${prefix} 登录页缺登录标题`).toBe(
        true,
      );
      // The promise of "login with one-time verification code via email" should be stated in three languages, not just the simplified version.
      expect(html, `${prefix} 登录页缺邮箱验证码说明`).toContain(otp);
      // The email uses a one-time verification code.
      expect(html, `${prefix} 登录页出现密码输入框`).not.toContain('type="password"');
      expect(html, `${prefix} 登录页缺一次性验证码输入`).toMatch(
        /<input[^>]*autocomplete="one-time-code"/iu,
      );
    }
  });

  it('公开站允许索引并发布 sitemap，账户面（登录页、桌面登录完成页）明确 noindex', () => {
    expect(robotsSource).toContain(
      "'User-agent: *\\nAllow: /\\nSitemap: https://pressay.ai/sitemap-index.xml\\n'",
    );

    const sitemap = readBuild('sitemap-0.xml');
    for (const { prefix } of LOCALES) {
      // All three languages in the account must be noindex: If only the simplified version has been indexed once, the other two languages will be indexed as well.
      for (const page of ['login', 'login-complete'] as const) {
        expect(pageHtml(prefix, page), `${prefix} ${page} 页缺 noindex`).toContain(
          '<meta name="robots" content="noindex, nofollow, noarchive"',
        );
        expect(sitemap, `${prefix} ${page} 页不该进 sitemap`).not.toContain(`/${prefix}/${page}/`);
      }
      expect(sitemap, `${prefix} 404 不该进 sitemap`).not.toContain(`/${prefix}/404/`);
      // The content page must be reversed in the sitemap, and this should be applied uniformly across all three languages.
      expect(sitemap, `${prefix} 下载页缺 sitemap 条目`).toContain(`/${prefix}/download/`);
    }
  });
});
