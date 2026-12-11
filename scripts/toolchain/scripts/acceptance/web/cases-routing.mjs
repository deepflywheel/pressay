/**
 * Website language routing and sign-in return cases (W1, W3, W4, W5, W6) in real browser contexts.
 * W2, the full routing matrix, is covered by the website's own `check:locale-routing`.
 *
 * Every context is a new private session with one preferred language. A visit records the chain
 * of documents the browser received, so a 404 shown only on the way to the final page is caught.
 */

/** The three first-choice browser languages the checklist names, in its order. */
const BROWSERS = [
  { locale: 'zh-CN', name: '简体' },
  { locale: 'zh-TW', name: '台湾繁体' },
  { locale: 'en-US', name: '英文' },
];

const chainText = (visit) => visit.chain.map((entry) => `${entry.status} ${entry.url}`).join(' → ');
const noErrorDocument = (visit) => visit.chain.every((entry) => entry.status < 400);

/**
 * The prefix a browser language must land on, taken from the website's routing check so both
 * tools judge by one table, and cross-checked against the site's own locale map.
 */
function expectedPrefix(t, locale) {
  const visitor = t.workspace.routing.VISITORS.find(
    (item) => item.saved === null && item.languages[0] === locale,
  );
  const prefix = t.host.prefixOf(locale);
  if (!visitor || visitor.expect !== prefix)
    throw new Error(`routing table and site locale map disagree for ${locale}`);
  return prefix;
}

async function chooseLanguage(page, nativeName) {
  await page.locator('[data-language-trigger]:not([disabled])').click();
  await page
    .locator('[data-language-menu] [role="menuitem"]')
    .filter({ hasText: nativeName })
    .click();
}

async function followSystem(page) {
  await page.locator('[data-language-trigger]:not([disabled])').click();
  await page.locator('[data-language-menu] [data-follow-system]').click();
}

export const CASES = [
  {
    id: 'W1',
    title: 'Browser language landing',
    async run(t) {
      for (const browser of BROWSERS) {
        const prefix = expectedPrefix(t, browser.locale);
        const { page } = await t.host.open(browser.locale);
        const visit = await t.host.visit(page, '/privacy/');
        t.note(`${browser.locale}`, visit);
        t.check(
          `${browser.name}首选语言的新隐私会话访问无前缀隐私页，落到对应语言同页`,
          visit.path === `/${prefix}/privacy/` &&
            visit.status === 200 &&
            visit.lang === t.host.htmlLangOf(browser.locale),
          `${visit.url}，状态 ${visit.status}，lang=${visit.lang}`,
        );
        t.check(
          `${browser.name}首选语言访问无前缀隐私页不闪现 404`,
          noErrorDocument(visit),
          chainText(visit),
        );
      }
    },
  },
  {
    id: 'W3',
    title: 'Saved language preference wins, follow-system restores',
    async run(t) {
      // Two browsers whose own language is not Traditional Chinese, so the saved choice is visible.
      for (const browser of BROWSERS.filter((item) => item.locale !== 'zh-TW')) {
        const own = expectedPrefix(t, browser.locale);
        const { page } = await t.host.open(browser.locale);
        await t.host.visit(page, `/${own}/pricing/`);
        await chooseLanguage(page, t.host.nativeName('zh-TW'));
        await t.host.settled(page);
        const saved = await page.evaluate((key) => localStorage.getItem(key), t.host.storageKey);
        const preferred = await t.host.visit(page, '/pricing/');
        t.check(
          `${browser.name}浏览器手动选择繁体后访问无前缀定价页，优先使用保存的繁体偏好`,
          saved === 'zh-hant' &&
            preferred.path === '/zh-hant/pricing/' &&
            preferred.status === 200 &&
            preferred.lang === t.host.htmlLangOf('zh-TW'),
          `保存值 ${saved}，${preferred.url}，lang=${preferred.lang}`,
        );
        await followSystem(page);
        await t.host.settled(page);
        const cleared = await page.evaluate((key) => localStorage.getItem(key), t.host.storageKey);
        const restored = await t.host.visit(page, '/pricing/');
        t.check(
          `${browser.name}浏览器恢复跟随系统后访问无前缀定价页，重新依据浏览器语言落地`,
          cleared === null &&
            restored.path === `/${own}/pricing/` &&
            restored.status === 200 &&
            restored.lang === t.host.htmlLangOf(browser.locale),
          `保存值 ${cleared}，${restored.url}，lang=${restored.lang}`,
        );
      }
    },
  },
  {
    id: 'W4',
    title: 'Query and anchor preserved',
    async run(t) {
      const search = '?utm_source=acceptance&ref=a%2Fb&q=%E4%B8%AD%E6%96%87';
      const hash = '#faq';
      for (const browser of BROWSERS) {
        const prefix = expectedPrefix(t, browser.locale);
        const { page } = await t.host.open(browser.locale);
        const visit = await t.host.visit(page, `/download/${search}${hash}`);
        t.note(`${browser.locale}`, visit);
        t.check(
          `${browser.name}浏览器访问带查询参数与锚点的无前缀下载链接，只增加正确语言前缀`,
          visit.path === `/${prefix}/download/` && visit.status === 200,
          `${visit.url}，状态 ${visit.status}`,
        );
        t.check(
          `${browser.name}浏览器访问无前缀下载链接，参数和值及锚点原样保留`,
          visit.search === search && visit.hash === hash,
          `查询 ${visit.search}，锚点 ${visit.hash}`,
        );
      }
    },
  },
  {
    id: 'W5',
    title: 'Sign-in return keeps language and next',
    async run(t) {
      const email = t.host.accounts.a;
      t.skip(
        '经 Google 登录后回到原语言或 next 指定页面',
        'Google 登录需要真实 Google 账号，脚本不持有',
      );

      for (const browser of BROWSERS) {
        const prefix = expectedPrefix(t, browser.locale);
        const { page } = await t.host.open(browser.locale);
        const landing = await t.host.visit(page, '/login/');
        await t.host.completeEmailLogin(page, email);
        const after = new URL(page.url());
        const lang = await page.locator('html').getAttribute('lang');
        t.check(
          `${browser.name}浏览器经邮箱验证码登录后回到原语言页面，不落到无前缀页面或 404`,
          landing.path === `/${prefix}/login/` &&
            after.pathname === `/${prefix}/` &&
            lang === t.host.htmlLangOf(browser.locale) &&
            noErrorDocument(landing),
          `登录页 ${landing.url}，登录后 ${after.href}，lang=${lang}`,
        );
      }

      {
        const { page } = await t.host.open('zh-TW');
        const next = '/zh-hant/pricing/';
        const landing = await t.host.visit(page, `/login/?next=${encodeURIComponent(next)}`);
        await t.host.completeEmailLogin(page, email);
        const after = new URL(page.url());
        t.check(
          '经邮箱验证码登录后回到 next 指定页面',
          landing.path === '/zh-hant/login/' && after.pathname === next,
          `登录页 ${landing.url}，登录后 ${after.href}`,
        );
      }

      {
        // An account page sends a signed-out visitor to the login page with itself as `next`.
        const { page } = await t.host.open('en-US');
        await t.host.visit(page, '/en/billing-subscription/');
        await page.waitForURL((url) => url.pathname === '/en/login/', { timeout: 30_000 });
        const login = new URL(page.url());
        await t.host.completeEmailLogin(page, email);
        const after = new URL(page.url());
        t.check(
          '由账单页带 next 进入登录，经邮箱验证码登录后回到该账单页',
          login.searchParams.get('next') === '/en/billing-subscription/' &&
            after.pathname === '/en/billing-subscription/',
          `登录页 ${login.href}，登录后 ${after.href}`,
        );
      }

      {
        // The desktop app opens the handoff page with a flow, a challenge and the chosen method.
        const { page } = await t.host.open('zh-CN');
        const ticket = page
          .waitForResponse(
            (response) =>
              response.url().endsWith('/api/v1/auth/handoff-tickets') &&
              response.request().method() === 'POST',
            { timeout: 90_000 },
          )
          .catch(() => null);
        await t.host.visit(page, `/zh-hans/desktop-login/#${t.host.desktopHandoff('email')}`);
        await page.waitForURL((url) => url.pathname === '/zh-hans/login/', { timeout: 30_000 });
        const login = new URL(page.url());
        await t.host.completeEmailLogin(page, email);
        const after = new URL(page.url());
        const lang = await page.locator('html').getAttribute('lang');
        t.check(
          '桌面发起的流程经邮箱验证码登录后回到原语言的交接页，不落到无前缀页面或 404',
          login.searchParams.get('next') === '/zh-hans/desktop-login/' &&
            after.pathname === '/zh-hans/desktop-login/' &&
            lang === t.host.htmlLangOf('zh-CN'),
          `登录页 ${login.pathname}${login.search}，登录后 ${after.pathname}，lang=${lang}`,
        );
        if (new URL(t.host.origin).hostname === '127.0.0.1') {
          const response = await ticket;
          t.check(
            '桌面发起的流程登录后官网签发交接票据并发起唤起',
            response !== null && response.ok(),
            response ? `交接票据接口状态 ${response.status()}` : '90 秒内没有交接票据请求',
          );
        } else {
          t.skip(
            '桌面发起的流程登录后官网签发交接票据并发起唤起',
            '交接页只在 127.0.0.1 的开发站唤起开发版桌面端，当前官网地址不是该主机',
          );
        }
        t.skip(
          '桌面交接完成（桌面端收到票据并登录）',
          '需要运行中的桌面端接收唤起并兑换票据，由桌面验收脚本的登录用例判定',
        );
      }
    },
  },
  {
    id: 'W6',
    title: 'Unknown path keeps path and language',
    async run(t) {
      const unknown = '/pressay-acceptance-unknown/deeper/';
      for (const browser of BROWSERS) {
        const prefix = expectedPrefix(t, browser.locale);
        const { page } = await t.host.open(browser.locale);
        const visit = await t.host.visit(page, `${unknown}?x=1`);
        t.note(`${browser.locale}`, visit);
        t.check(
          `${browser.name}浏览器访问未知无前缀路径，保留原路径并落到对应语言前缀`,
          visit.path === `/${prefix}${unknown}` && visit.search === '?x=1',
          visit.url,
        );
        t.check(
          `${browser.name}浏览器访问未知无前缀路径，返回真实 404 而非成功状态`,
          visit.status === 404,
          `最终文档状态 ${visit.status}；${chainText(visit)}`,
        );
        t.check(
          `${browser.name}浏览器访问未知无前缀路径，不错误跳回首页`,
          visit.path !== `/${prefix}/` && visit.path !== '/',
          visit.url,
        );
        if (t.host.serverLayer) {
          t.check(
            `${browser.name}浏览器访问未知无前缀路径，404 页为对应语言`,
            visit.lang === t.host.htmlLangOf(browser.locale),
            `lang=${visit.lang}`,
          );
        } else {
          t.skip(
            `${browser.name}浏览器访问未知无前缀路径，404 页为对应语言`,
            '各语言 404 页由部署的 Nginx 规则选出，本地开发站没有这层；对带服务层的测试环境加 --server 判定',
          );
        }
      }
    },
  },
];
