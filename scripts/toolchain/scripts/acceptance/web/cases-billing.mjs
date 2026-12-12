/**
 * Website and Stripe Sandbox parts of the billing checklist (B1, B3–B7, B9, B10, B12, B17, B18)
 * and the website part of U5.
 *
 * The cases drive the local website and the Stripe-hosted Checkout, Alipay Sandbox page and
 * Customer Portal in a browser, read the product's own account API for the plan and the paid
 * period, and read the Stripe API for what the Dashboard would show. Renewal, payment failure
 * and expiry are produced by advancing the Test Clock the customer is bound to.
 *
 * The server creates Stripe customers without a test clock (provider.ts `customer()`); it only
 * adopts an existing customer whose metadata carries the billing account identifier. A customer
 * is on a clock only when it was prepared that way before the account's first order, as the
 * checklist's preparation asks. The cases detect the clock at run time and leave every criterion
 * that needs time travel unjudged, with the reason, when there is none.
 *
 * Account A (`dev@df.test`) carries the card cases, account B (`billing@df.test`) the Alipay
 * case and the Free comparison. The cases are stateful and meant to run in the listed order,
 * starting from two Free accounts; a criterion whose starting state is not met is left unjudged.
 * App Store and Google Play parts are never judged here.
 */
import {
  CARDS,
  authorizeTestPayment,
  checkoutFailureText,
  botChallenged,
  checkoutMethods,
  checkoutSettled,
  checkoutText,
  failTestPayment,
  isCheckoutUrl,
  isTestPaymentUrl,
  leaveCheckout,
  leavePortal,
  payCheckoutWithAlipay,
  payCheckoutWithCard,
  portalCancelRenewal,
  portalPayOpenInvoice,
  portalResumeRenewal,
  portalSetDefaultCard,
  portalText,
  waitForCheckout,
  waitForPortal,
} from './stripe-pages.mjs';

/** The billing cases run in English so the Stripe-hosted pages are English too. */
const SITE = { locale: 'en-US', prefix: 'en' };
const STORE = '商店付款确认需本人操作';
const NO_CLOCK =
  '账号对应的 Sandbox Customer 未绑定 Test Clock：服务端创建 Customer 时不带 test_clock，只认领 metadata.billing_account_id 相同的既有 Customer，而该标识没有接口可读；须按 Billing 测试准备在账号首单前预建绑定 Test Clock 的 Customer，或由产品提供开发环境下为新建 Customer 指定 test_clock 的钩子';
const HOUR = 3600;

const iso = (seconds) => new Date(seconds * 1000).toISOString();
const sameInstant = (left, right) =>
  Boolean(left && right) && Math.abs(Date.parse(left) - Date.parse(right)) < 1000;
const ms = (value) => (value ? Date.parse(value) : 0);
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function copyOf(t) {
  return Object.fromEntries(
    Object.entries(t.workspace.billingCopy).map(([key, value]) => [key, value[SITE.locale]]),
  );
}

/** A page signed in as account `a` or `b`; reuses the run's stored session unless `fresh`. */
async function signedIn(t, who, { fresh = false } = {}) {
  const saved = fresh ? null : t.state.sessions[who];
  const opened = await t.host.open(SITE.locale, saved ? { storageState: saved } : {});
  if (!saved) {
    await t.host.signIn(opened.page, { prefix: SITE.prefix, email: t.host.accounts[who] });
    t.state.sessions[who] = await opened.context.storageState();
  }
  return opened;
}

const account = async (t, page) => (await t.host.call(page, 'GET', '/api/v1/billing/account')).body;
const orderOf = async (t, page, id) =>
  (await t.host.call(page, 'GET', `/api/v1/billing/orders/${id}`)).body;

const isPro = (value) => value?.entitlement?.source === 'pro';
const canPurchase = (value) => (value?.purchasableOfferIds ?? []).length > 0;
const hasLiveSubscription = (value) =>
  Boolean(value?.subscription) && value.subscription.state !== 'ended';
const describe = (value) =>
  `套餐 ${value?.entitlement?.source ?? '未知'}，截止 ${value?.entitlement?.paidThrough ?? '—'}，订阅 ${value?.subscription?.state ?? '无'}，可购 ${(value?.purchasableOfferIds ?? []).length} 项`;

/** Opens the billing page and returns what it shows together with the account it rendered from. */
async function readBilling(t, page) {
  await t.host.visit(page, `/${SITE.prefix}/billing-subscription/`);
  await page.locator('[data-billing-payment]').waitFor({ state: 'visible', timeout: 45_000 });
  return {
    email: (
      await page.locator('[data-billing-account] [data-user-content]').first().innerText()
    ).trim(),
    paidThrough: await page.locator('[data-billing-payment] time').getAttribute('datetime'),
    account: await account(t, page),
  };
}

/** Selects a control React Aria renders as a visually hidden input. */
async function choose(page, control) {
  await control.waitFor({ state: 'attached', timeout: 45_000 });
  if (await control.isChecked()) return;
  await control.focus();
  await page.keyboard.press('Space');
  // UNVERIFIED: HeroUI radios and checkboxes accept Space on the focused input; fall back to a click.
  if (!(await control.isChecked())) await control.check({ force: true });
}

/**
 * From the subscribe page: choose the interval, accept the terms and continue to Stripe
 * Checkout. Returns the order the website created.
 */
async function beginCheckout(t, page, interval) {
  const copy = copyOf(t);
  await t.host.visit(page, `/${SITE.prefix}/subscribe/`);
  const label = interval === 'year' ? copy.year : copy.month;
  await choose(page, page.getByRole('radio', { name: new RegExp(`^${escapeRegExp(label)}`, 'u') }));
  await choose(page, page.getByRole('checkbox'));
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/billing/orders') && response.request().method() === 'POST',
    { timeout: 60_000 },
  );
  await page.getByRole('button', { name: copy.continue, exact: true }).click();
  const order = await (await created).json();
  await waitForCheckout(page);
  return { orderId: order.id, checkoutPath: new URL(page.url()).pathname };
}

/** From the payment return page: continue the same order back into its Checkout. */
async function resumeCheckout(t, page, orderId) {
  const copy = copyOf(t);
  if (!new URL(page.url()).pathname.endsWith('/billing/return/'))
    await t.host.visit(page, `/${SITE.prefix}/billing/return/?orderId=${orderId}`);
  await page.getByRole('button', { name: copy.continue, exact: true }).click({ timeout: 60_000 });
  await waitForCheckout(page);
  return new URL(page.url()).pathname;
}

/** Why a payment that should have succeeded did not leave Checkout, or null when it did. */
async function refusedByCheckout(page) {
  const settled = await checkoutSettled(page);
  if (settled.left) return null;
  if (settled.challenged) {
    return `Stripe 收银台对自动化浏览器触发了人机验证并拒绝了成功测试卡（${settled.refusal ?? '无提示'}）；脚本不应答人机验证，这笔付款须由人在浏览器里完成后再跑其后的用例`;
  }
  return `成功测试卡提交后 60 秒内没有离开收银台（${settled.refusal ?? '无提示'}）`;
}

/** Waits for the website to finish the paid return, which lands on the billing page. */
async function waitForPaidReturn(t, page) {
  // The return page stops waiting after its own limit; the callers judge the account afterwards.
  await page
    .waitForURL(
      (url) =>
        url.origin === t.host.origin && url.pathname === `/${SITE.prefix}/billing-subscription/`,
      { timeout: t.host.settleSeconds * 1000 },
    )
    .catch(() => {});
}

/** The Stripe customer of an account: the one this run paid with, else the one with a subscription. */
async function stripeCustomer(t, who) {
  if (t.state.customers[who]) return t.state.customers[who];
  const candidates = await t.stripe.customersByEmail(t.host.accounts[who]);
  for (const customer of candidates) {
    const subscriptions = await t.stripe.subscriptions(customer.id);
    if (subscriptions.some((item) => !['canceled', 'incomplete_expired'].includes(item.status))) {
      t.state.customers[who] = customer;
      return customer;
    }
  }
  if (candidates.length === 1) t.state.customers[who] = candidates[0];
  return t.state.customers[who] ?? null;
}

/** The customer's current subscription and test clock, or the reason they cannot be used. */
async function liveSubscription(t, who) {
  const customer = await stripeCustomer(t, who);
  if (!customer) return { reason: 'Stripe Sandbox 中找不到该账号的 Pressay Customer' };
  const subscription = (await t.stripe.subscriptions(customer.id)).find(
    (item) => !['canceled', 'incomplete_expired'].includes(item.status),
  );
  if (!subscription) return { reason: '该账号在 Stripe Sandbox 中没有未结束的订阅' };
  return { customer, subscription, clock: t.stripe.clockOf(customer) };
}

async function openPortal(t, page) {
  const copy = copyOf(t);
  await readBilling(t, page);
  await page
    .locator('[data-billing-subscription]')
    .getByRole('button', { name: copy.subscription, exact: true })
    .click();
  await waitForPortal(page);
}

/** Polls the account as the page would read it until `done` holds or the settle window ends. */
const settleAccount = (t, page, done) => t.host.until(() => account(t, page), done);

/** Records the same unjudged reason for several criteria. */
function skipAll(t, names, reason) {
  for (const name of names) t.skip(name, reason);
}

/**
 * The run's one first purchase on account A: monthly, by card, with a second signed-in session
 * opened before the payment. B4 and B5 both judge what was observed around this payment.
 */
async function monthlyPurchase(t) {
  if (t.state.purchase) return t.state.purchase;
  const payer = await signedIn(t, 'a');
  const before = await account(t, payer.page);
  if (!canPurchase(before) || isPro(before)) {
    t.state.purchase = { blocked: `账号 A 开始时不是可购买的 Free 状态（${describe(before)}）` };
    return t.state.purchase;
  }
  const observer = await signedIn(t, 'a', { fresh: true });
  const observerBefore = await readBilling(t, observer.page);
  const started = await beginCheckout(t, payer.page, 'month');
  await payCheckoutWithCard(payer.page, CARDS.success);
  const refused = await refusedByCheckout(payer.page);
  if (refused) {
    t.evidence('checkout-refused.png', await payer.page.screenshot({ fullPage: true }));
    t.state.purchase = { blocked: refused };
    return t.state.purchase;
  }
  await waitForPaidReturn(t, payer.page);
  await settleAccount(t, payer.page, isPro);
  const firstView = await readBilling(t, payer.page);
  const secondView = await readBilling(t, payer.page);
  await observer.page.reload();
  const observerAfter = await readBilling(t, observer.page);
  const order = await orderOf(t, payer.page, started.orderId);
  const found = await t.stripe.checkoutForOrder(t.host.accounts.a, started.orderId);
  if (found) t.state.customers.a = found.customer;
  t.state.purchase = { order, firstView, secondView, observerBefore, observerAfter };
  return t.state.purchase;
}

/** Opens the monthly and the yearly Checkout once per run and keeps what they showed. */
async function inspectCheckouts(t) {
  if (t.state.checkouts) return t.state.checkouts;
  const { page } = await signedIn(t, 'a');
  const before = await account(t, page);
  if (!canPurchase(before)) {
    t.state.checkouts = { blocked: `账号 A 当前不能发起新购（${describe(before)}）` };
    return t.state.checkouts;
  }
  const result = {};
  for (const interval of ['month', 'year']) {
    const started = await beginCheckout(t, page, interval);
    const found = await t.stripe.checkoutForOrder(t.host.accounts.a, started.orderId);
    const session = found ? await t.stripe.session(found.session.id) : null;
    result[interval] = {
      text: await checkoutText(page),
      methods: await checkoutMethods(page),
      screenshot: await page.screenshot({ fullPage: true }),
      // UNVERIFIED: with a payment method configuration the session still lists the offered
      // types in `payment_method_types`.
      types: session?.payment_method_types ?? null,
      subtotal: session?.amount_subtotal ?? null,
      currency: session?.currency ?? null,
      interval: session?.line_items?.data?.[0]?.price?.recurring?.interval ?? null,
      automaticTax: session?.automatic_tax?.enabled ?? null,
    };
    await leaveCheckout(page);
  }
  t.state.checkouts = result;
  return result;
}

/** Brings a subscribed account back to Free the way the checklist prepares it: stop renewal, pass the period. */
async function backToFree(t, who, page) {
  const live = await liveSubscription(t, who);
  if (live.reason || !live.clock) return false;
  await t.stripe.setCancelAtPeriodEnd(live.subscription.id, true);
  await t.stripe.advanceClock(live.clock, t.stripe.periodEnd(live.subscription) + HOUR + 60);
  const after = await settleAccount(t, page, (value) => !isPro(value) && canPurchase(value));
  return !isPro(after) && canPurchase(after);
}

export const CASES = [
  {
    id: 'U5',
    title: 'Abandoned payment and entitlement consistency (website part)',
    billing: true,
    async run(t) {
      const copy = copyOf(t);
      t.skip(
        '由桌面升级进入官网，通过默认浏览器进入订阅流程',
        '桌面端唤起默认浏览器由桌面验收脚本驱动；本脚本从桌面升级所打开的官网定价页接续',
      );
      t.skip('在收银台放弃付款后切回桌面再次升级（桌面端入口）', '需要运行中的桌面端发起升级');
      const { page } = await signedIn(t, 'a');
      const before = await account(t, page);
      const purchaseChecks = [
        '未同意条款时尝试支付，不能进入 Stripe',
        '在收银台放弃付款后再次升级，未完成订单可继续支付',
        '继续支付未完成订单时不另建订单',
      ];
      if (!canPurchase(before) || isPro(before)) {
        skipAll(t, purchaseChecks, `账号 A 开始时不是可购买的 Free 状态（${describe(before)}）`);
      } else {
        const orderPosts = [];
        page.on('request', (request) => {
          if (request.method() === 'POST' && request.url().endsWith('/api/v1/billing/orders'))
            orderPosts.push(request.url());
        });
        // The desktop upgrade opens the pricing page (desktop billing-url.ts); Pro leads to subscribe.
        await t.host.visit(page, `/${SITE.prefix}/pricing/`);
        await page.locator('[data-plan-cta="pro"]').click();
        await page.waitForURL((url) => url.pathname === `/${SITE.prefix}/subscribe/`, {
          timeout: 30_000,
        });
        const pay = page.getByRole('button', { name: copy.continue, exact: true });
        await pay.waitFor({ state: 'visible', timeout: 45_000 });
        const disabled = await pay.isDisabled();
        await pay.click({ force: true, timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(4000);
        t.check(
          purchaseChecks[0],
          disabled && orderPosts.length === 0 && new URL(page.url()).origin === t.host.origin,
          `支付按钮${disabled ? '禁用' : '可用'}，建单请求 ${orderPosts.length} 次，当前 ${page.url()}`,
        );

        const started = await beginCheckout(t, page, 'month');
        await leaveCheckout(page);
        await page.waitForURL((url) => url.pathname === `/${SITE.prefix}/billing/return/`, {
          timeout: 60_000,
        });
        const returned = new URL(page.url()).searchParams.get('orderId');
        const postsBeforeResume = orderPosts.length;
        // Upgrading again from the account's billing page offers the unfinished order.
        await readBilling(t, page);
        await page
          .locator('[data-billing-subscription]')
          .getByRole('link', { name: copy.continue, exact: true })
          .click();
        const resumedPath = await resumeCheckout(t, page, started.orderId);
        const pending = (await account(t, page)).pendingOrderId;
        t.check(
          purchaseChecks[1],
          returned === started.orderId &&
            isCheckoutUrl(page.url()) &&
            resumedPath === started.checkoutPath,
          `回跳订单 ${returned}，继续后${resumedPath === started.checkoutPath ? '回到同一收银台' : '进入了另一收银台'}`,
        );
        t.check(
          purchaseChecks[2],
          pending === started.orderId && orderPosts.length === postsBeforeResume,
          `待支付订单 ${pending}，原订单 ${started.orderId}，继续期间建单请求 ${orderPosts.length - postsBeforeResume} 次`,
        );
        await leaveCheckout(page);
      }

      const writes = [];
      page.on('request', (request) => {
        if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/'))
          writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
      });
      const planBefore = (await account(t, page)).entitlement.source;
      const writesBefore = writes.length;
      const visit = await t.host.visit(page, '/claim-pro/');
      const title = page.locator('[data-claim-title]');
      await title.waitFor({ state: 'visible', timeout: 30_000 });
      const titleText = (await title.innerText()).trim();
      await page.waitForTimeout(3000);
      t.check(
        '访问旧公测领取页，明确公测已结束',
        visit.path === `/${SITE.prefix}/claim-pro/` && /beta has ended/iu.test(titleText),
        `${visit.url}：${titleText}`,
      );
      const appLinks = await page.locator('a[href^="pressay"]').count();
      t.check(
        '访问旧公测领取页，不唤起 App',
        appLinks === 0 && new URL(page.url()).pathname === `/${SITE.prefix}/claim-pro/`,
        `唤起链接 ${appLinks} 个，当前 ${page.url()}`,
      );
      const planAfter = (await account(t, page)).entitlement.source;
      t.check(
        '访问旧公测领取页，不授予 Pro',
        planAfter === planBefore && writes.length === writesBefore,
        `套餐 ${planBefore} → ${planAfter}，写请求 ${writes.slice(writesBefore).join('、') || '无'}`,
      );
    },
  },
  {
    id: 'B1',
    title: 'Purchase preparation (Stripe Checkout)',
    billing: true,
    async run(t) {
      t.skip('App Store 与 Google Play 系统确认页显示所选周期、币种和每期总价', STORE);
      t.skip('其他商店地区显示对应的本地价格', STORE);
      const names = [
        '月付 Stripe Checkout 显示所选周期、币种和每期总价（USD 15）',
        '年付 Stripe Checkout 显示所选周期、币种和每期总价（USD 120）',
        '适用税费在 Stripe Checkout 单列',
      ];
      const seen = await inspectCheckouts(t);
      if (seen.blocked) return skipAll(t, names, seen.blocked);
      t.evidence('checkout-month.png', seen.month.screenshot);
      t.evidence('checkout-year.png', seen.year.screenshot);
      t.evidence('checkout-month.txt', seen.month.text);
      t.evidence('checkout-year.txt', seen.year.text);
      t.check(
        names[0],
        /\$\s?15\.00/u.test(seen.month.text) &&
          /month/iu.test(seen.month.text) &&
          seen.month.subtotal === 1500 &&
          seen.month.currency === 'usd' &&
          seen.month.interval === 'month',
        `会话小计 ${seen.month.subtotal} ${seen.month.currency}／${seen.month.interval}`,
      );
      t.check(
        names[1],
        /\$\s?120\.00/u.test(seen.year.text) &&
          // Checkout words the yearly interval as "billed annually".
          /year|annual/iu.test(seen.year.text) &&
          seen.year.subtotal === 12000 &&
          seen.year.currency === 'usd' &&
          seen.year.interval === 'year',
        `会话小计 ${seen.year.subtotal} ${seen.year.currency}／${seen.year.interval}`,
      );
      t.check(
        names[2],
        [seen.month, seen.year].every((item) => /\btax\b/iu.test(item.text) && item.automaticTax),
        `自动计税 月 ${seen.month.automaticTax}／年 ${seen.year.automaticTax}`,
      );
    },
  },
  {
    id: 'B17',
    title: 'Payment methods offered by Checkout',
    billing: true,
    async run(t) {
      t.skip(
        '曾以支付宝月付、现有年付发票待缴的账号从 Portal 打开的年付发票付款页仅提供银行卡',
        '需要曾以支付宝月付且有年付发票待缴的账号；官网当前没有换周期入口，脚本无法备出该状态',
      );
      const names = [
        '月付 Checkout 提供银行卡',
        '支付宝已开放时月付 Checkout 提供支付宝',
        '年付 Checkout 仅提供银行卡',
      ];
      const seen = await inspectCheckouts(t);
      if (seen.blocked) return skipAll(t, names, seen.blocked);
      t.check(
        names[0],
        seen.month.methods.card && (seen.month.types ?? []).includes('card'),
        `页面银行卡 ${seen.month.methods.card}，会话 ${JSON.stringify(seen.month.types)}`,
      );
      if (t.stripe.alipayEnabled) {
        t.check(
          names[1],
          seen.month.methods.alipay && (seen.month.types ?? []).includes('alipay'),
          `页面支付宝 ${seen.month.methods.alipay}，会话 ${JSON.stringify(seen.month.types)}`,
        );
      } else {
        t.skip(
          names[1],
          '本环境未开放支付宝月付（PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED 不为 true）',
        );
      }
      t.check(
        names[2],
        seen.year.methods.card &&
          !seen.year.methods.alipay &&
          JSON.stringify(seen.year.types) === JSON.stringify(['card']),
        `页面银行卡 ${seen.year.methods.card}／支付宝 ${seen.year.methods.alipay}，会话 ${JSON.stringify(seen.year.types)}`,
      );
    },
  },
  {
    id: 'B3',
    title: 'Payment confirmation: cancel and decline (Stripe)',
    billing: true,
    async run(t) {
      t.skip('在 App Store、Google Play 系统付款页取消付款后 Pressay 显示原套餐', STORE);
      t.skip('Google Play 拒付测试付款方式：收银台提示付款失败，Pressay 显示原套餐', STORE);
      const names = [
        '在 Stripe Checkout 取消付款后回到 Pressay，显示原套餐',
        'Stripe 拒付测试卡付款时收银台提示付款失败',
        'Stripe 拒付后 Pressay 显示原套餐',
      ];
      const { page } = await signedIn(t, 'a');
      const before = await account(t, page);
      if (!canPurchase(before))
        return skipAll(t, names, `账号 A 当前不能发起新购（${describe(before)}）`);
      const started = await beginCheckout(t, page, 'month');
      await leaveCheckout(page);
      const afterCancel = await readBilling(t, page);
      t.check(
        names[0],
        afterCancel.account.entitlement.source === before.entitlement.source &&
          afterCancel.paidThrough === before.entitlement.paidThrough,
        `取消前 ${describe(before)}；取消后 ${describe(afterCancel.account)}`,
      );
      await resumeCheckout(t, page, started.orderId);
      await payCheckoutWithCard(page, CARDS.declined);
      const failure = await checkoutFailureText(page);
      // When the bot check has fired, Checkout refuses every card: the refusal proves nothing
      // about the declined test card.
      const challenged = await botChallenged(page);
      if (challenged) {
        t.skip(
          names[1],
          `收银台提示「${failure ?? '无'}」，但同时触发了人机验证：此时成功测试卡同样被拒，不能归因于拒付测试卡`,
        );
      } else {
        t.check(
          names[1],
          failure !== null && isCheckoutUrl(page.url()),
          failure ?? '45 秒内收银台没有出现失败提示',
        );
      }
      t.evidence('checkout-declined.png', await page.screenshot({ fullPage: true }));
      await leaveCheckout(page);
      const afterDecline = await readBilling(t, page);
      t.check(
        names[2],
        afterDecline.account.entitlement.source === before.entitlement.source &&
          afterDecline.paidThrough === before.entitlement.paidThrough,
        `拒付后 ${describe(afterDecline.account)}`,
      );
    },
  },
  {
    id: 'B4',
    title: 'Entitlement delivery (Stripe monthly)',
    billing: true,
    async run(t) {
      t.skip('通过 App Store、Google Play 收银台完成月付后套餐显示 Pro 且截止日期一致', STORE);
      t.skip(
        'Stripe 付款后在 iOS App Store 版与 Android Google Play 版核对 Pro、截止日期与只读账单',
        '需在 iOS 与 Android 候选构建上登录同一账号核对，由真机用例执行',
      );
      t.skip('Apple App Store 或 Google Play 付款后在另外两个渠道核对', STORE);
      const names = [
        '通过 Stripe 收银台完成月付后，用付款账号打开套餐及账单，套餐显示 Pro',
        '重新打开页面，两次看到的权益截止日期均与本次月付购买的服务期一致',
      ];
      const purchase = await monthlyPurchase(t);
      if (purchase.blocked) return skipAll(t, names, purchase.blocked);
      t.note('order', purchase.order);
      t.check(
        names[0],
        isPro(purchase.firstView.account) && isPro(purchase.secondView.account),
        `${describe(purchase.firstView.account)}（套餐取自账单页所用的账户接口）`,
      );
      t.check(
        names[1],
        purchase.order.status === 'paid' &&
          sameInstant(purchase.firstView.paidThrough, purchase.order.serviceEndsAt) &&
          sameInstant(purchase.secondView.paidThrough, purchase.order.serviceEndsAt),
        `首次 ${purchase.firstView.paidThrough}，重开 ${purchase.secondView.paidThrough}，本次服务期至 ${purchase.order.serviceEndsAt}`,
      );
    },
  },
  {
    id: 'B5',
    title: 'Subscription use across sessions and accounts (website)',
    billing: true,
    async run(t) {
      const copy = copyOf(t);
      t.skip('iOS、Android 端付款或刷新的同项核对', STORE);
      const first = '两端同时登录账号 A，在一端完成付款后另一端刷新，显示购买后的 Pro 权益';
      const second = '账号 A 完成付款后在相同设备上切换到 Free 账号 B，显示 B 的账号和 Free 套餐';
      const purchase = await monthlyPurchase(t);
      if (purchase.blocked) {
        t.skip(first, purchase.blocked);
      } else {
        t.check(
          first,
          !isPro(purchase.observerBefore.account) &&
            isPro(purchase.observerAfter.account) &&
            sameInstant(purchase.observerAfter.paidThrough, purchase.order.serviceEndsAt),
          `另一端付款前 ${describe(purchase.observerBefore.account)}；刷新后 ${describe(purchase.observerAfter.account)}`,
        );
      }
      const { page } = await signedIn(t, 'a', { fresh: true });
      const asA = await readBilling(t, page);
      if (!isPro(asA.account))
        return t.skip(second, `账号 A 不是已付款状态（${describe(asA.account)}）`);
      await page
        .locator('[data-billing-account]')
        .getByRole('button', { name: copy.signOut, exact: true })
        .click();
      await page
        .locator('[data-account-dialog]')
        .getByRole('button', { name: copy.signOut, exact: true })
        .click();
      await page.waitForURL((url) => url.pathname === `/${SITE.prefix}/`, { timeout: 30_000 });
      // The sign-out ended the server session the stored state of account A pointed at.
      t.state.sessions.a = null;
      await t.host.signIn(page, { prefix: SITE.prefix, email: t.host.accounts.b });
      const asB = await readBilling(t, page);
      if (isPro(asB.account) || hasLiveSubscription(asB.account))
        return t.skip(second, `账号 B 不是 Free 对照账号（${describe(asB.account)}）`);
      t.check(
        second,
        asB.email === t.host.accounts.b && asB.account.entitlement.source === 'free',
        `页面账号 ${asB.email}，${describe(asB.account)}`,
      );
    },
  },
  {
    id: 'B12',
    title: 'Restore after clearing site data (Stripe)',
    billing: true,
    async run(t) {
      t.skip('清除本机应用数据后在 iOS、Android 端登录原账号并重新打开商店订阅管理', STORE);
      const names = [
        '有有效订阅时清除站点数据再登录原账号，显示原 Pro 权益和截止日期',
        '通过官网重新打开订阅管理，原订阅的管理入口可用',
      ];
      const old = await signedIn(t, 'a');
      const before = await readBilling(t, old.page);
      if (!isPro(before.account) || !hasLiveSubscription(before.account))
        return skipAll(t, names, `账号 A 没有有效的官网订阅（${describe(before.account)}）`);
      // A new context has no cookie and no storage: the site data of the earlier session is gone.
      const cleared = await signedIn(t, 'a', { fresh: true });
      const after = await readBilling(t, cleared.page);
      t.check(
        names[0],
        isPro(after.account) && sameInstant(after.paidThrough, before.paidThrough),
        `清除前截止 ${before.paidThrough}；重新登录后 ${describe(after.account)}`,
      );
      await openPortal(t, cleared.page);
      const text = await portalText(cleared.page);
      t.evidence('portal.png', await cleared.page.screenshot({ fullPage: true }));
      t.check(
        names[1],
        new URL(cleared.page.url()).hostname === 'billing.stripe.com',
        text.slice(0, 80),
      );
    },
  },
  {
    id: 'B9',
    title: 'Cancel and resume renewal (Stripe Portal)',
    billing: true,
    async run(t) {
      t.skip('从 Pressay 打开 App Store、Google Play 订阅管理页取消续订并恢复续订', STORE);
      const names = [
        '从 Pressay 打开 Stripe 订阅管理页取消续订，渠道界面显示已取消续订',
        '取消续订后 Pressay 在已付期内仍显示 Pro，原截止日期保持不变',
        '已付期结束前在 Stripe 恢复续订，渠道界面显示将继续续订',
        '恢复续订后 Pressay 显示原权益截止日期',
      ];
      const { page } = await signedIn(t, 'a');
      const before = await readBilling(t, page);
      const live = await liveSubscription(t, 'a');
      if (!isPro(before.account) || !before.account.subscription?.renews || live.reason)
        return skipAll(
          t,
          names,
          live.reason ?? `账号 A 没有正在续订的官网订阅（${describe(before.account)}）`,
        );
      await openPortal(t, page);
      await portalCancelRenewal(page);
      const cancelledText = await portalText(page);
      t.evidence('portal-cancelled.png', await page.screenshot({ fullPage: true }));
      const cancelled = await t.stripe.subscription(live.subscription.id);
      t.check(
        names[0],
        cancelled.cancel_at_period_end === true && /cancel/iu.test(cancelledText),
        `Stripe 订阅 cancel_at_period_end=${cancelled.cancel_at_period_end}，状态 ${cancelled.status}`,
      );
      await leavePortal(page);
      const stopped = await settleAccount(t, page, (value) => value.subscription?.renews === false);
      const stoppedView = await readBilling(t, page);
      t.check(
        names[1],
        stopped.subscription?.renews === false &&
          isPro(stoppedView.account) &&
          sameInstant(stoppedView.paidThrough, before.paidThrough),
        `取消前截止 ${before.paidThrough}；取消后 ${describe(stoppedView.account)}，续订 ${stopped.subscription?.renews}`,
      );
      await openPortal(t, page);
      await portalResumeRenewal(page);
      t.evidence('portal-resumed.png', await page.screenshot({ fullPage: true }));
      const resumed = await t.stripe.subscription(live.subscription.id);
      t.check(
        names[2],
        resumed.cancel_at_period_end === false && resumed.status === 'active',
        `Stripe 订阅 cancel_at_period_end=${resumed.cancel_at_period_end}，状态 ${resumed.status}`,
      );
      await leavePortal(page);
      const renewing = await settleAccount(t, page, (value) => value.subscription?.renews === true);
      const renewingView = await readBilling(t, page);
      t.check(
        names[3],
        renewing.subscription?.renews === true &&
          isPro(renewingView.account) &&
          sameInstant(renewingView.paidThrough, before.paidThrough),
        `恢复后 ${describe(renewingView.account)}，续订 ${renewing.subscription?.renews}`,
      );
    },
  },
  {
    id: 'B6',
    title: 'Periodic renewal (Stripe Test Clock)',
    billing: true,
    async run(t) {
      t.skip(
        '在 Apple Sandbox、Google Play 测试环境等待实际续费后仍显示 Pro 且截止日期更新',
        STORE,
      );
      const names = [
        '完成订阅并等待 Stripe 实际续费，续费后重开账单页仍显示 Pro',
        '续费后权益截止日期更新到本次续费对应的日期',
      ];
      const { page } = await signedIn(t, 'a');
      const before = await readBilling(t, page);
      const live = await liveSubscription(t, 'a');
      if (!isPro(before.account) || !before.account.subscription?.renews || live.reason)
        return skipAll(
          t,
          names,
          live.reason ?? `账号 A 没有正在续订的官网订阅（${describe(before.account)}）`,
        );
      if (!live.clock) return skipAll(t, names, NO_CLOCK);
      await t.stripe.advanceClock(live.clock, t.stripe.periodEnd(live.subscription) + HOUR + 60);
      const renewed = await t.stripe.subscription(live.subscription.id);
      const expected = iso(t.stripe.periodEnd(renewed));
      await settleAccount(
        t,
        page,
        (value) => ms(value.entitlement.paidThrough) > Date.parse(before.paidThrough),
      );
      const after = await readBilling(t, page);
      t.check(names[0], isPro(after.account), describe(after.account));
      // UNVERIFIED: the paid period the product shows after a renewal equals Stripe's new period end.
      t.check(
        names[1],
        renewed.status === 'active' &&
          ms(after.paidThrough) > Date.parse(before.paidThrough) &&
          sameInstant(after.paidThrough, expected),
        `续费前 ${before.paidThrough}，续费后 ${after.paidThrough}，Stripe 新周期至 ${expected}`,
      );
    },
  },
  {
    id: 'B7',
    title: 'Renewal failure and recovery (Stripe Test Clock)',
    billing: true,
    async run(t) {
      t.skip('Apple 续费失败期间原已付截止日期不变，续费恢复后显示 Pro 和更新后的截止日期', STORE);
      t.skip(
        'Google Play 续费失败：静默宽限期内仍显示 Pro，进入保留期显示 Free，续费恢复后显示 Pro',
        STORE,
      );
      const names = [
        'Stripe 把默认扣款卡改为续费失败测试卡，续费失败后原已付截止日期保持不变',
        '更新为可用测试卡并补缴原欠费发票后，显示 Pro 和恢复后的权益截止日期',
      ];
      const { page } = await signedIn(t, 'a');
      const before = await readBilling(t, page);
      const live = await liveSubscription(t, 'a');
      if (!isPro(before.account) || !before.account.subscription?.renews || live.reason)
        return skipAll(
          t,
          names,
          live.reason ?? `账号 A 没有正在续订的官网订阅（${describe(before.account)}）`,
        );
      if (!live.clock) return skipAll(t, names, NO_CLOCK);
      await openPortal(t, page);
      await portalSetDefaultCard(page, CARDS.failsOnRenewal);
      await leavePortal(page);
      await t.stripe.advanceClock(live.clock, t.stripe.periodEnd(live.subscription) + HOUR + 60);
      const failed = await settleAccount(
        t,
        page,
        (value) => value.subscription?.state === 'payment_due',
      );
      const failedView = await readBilling(t, page);
      const openInvoice = (await t.stripe.invoices(live.subscription.id)).find(
        (invoice) => invoice.status === 'open',
      );
      t.check(
        names[0],
        failed.subscription?.state === 'payment_due' &&
          Boolean(openInvoice) &&
          sameInstant(failedView.paidThrough, before.paidThrough),
        `订阅状态 ${failed.subscription?.state}，欠费发票 ${openInvoice ? '有' : '无'}，失败前截止 ${before.paidThrough}，失败后 ${failedView.paidThrough}`,
      );
      if (!openInvoice) return t.skip(names[1], '续费没有按预期失败，没有欠费发票可补缴');
      await openPortal(t, page);
      await portalSetDefaultCard(page, CARDS.recovery);
      // Pay the overdue invoice in the Portal; when that control is not there, wait for Stripe's retry.
      const paidInPortal = await portalPayOpenInvoice(page).then(
        () => true,
        () => false,
      );
      await leavePortal(page).catch(() => {});
      for (let round = 0; round < 6; round += 1) {
        const status = (await t.stripe.invoices(live.subscription.id)).find(
          (invoice) => invoice.id === openInvoice.id,
        )?.status;
        if (status === 'paid') break;
        await t.stripe.advanceClock(
          live.clock,
          (await t.stripe.clockTime(live.clock)) + 2 * 24 * HOUR,
        );
      }
      const recovered = await t.stripe.subscription(live.subscription.id);
      const expected = iso(t.stripe.periodEnd(recovered));
      await settleAccount(
        t,
        page,
        (value) => ms(value.entitlement.paidThrough) > Date.parse(before.paidThrough),
      );
      const after = await readBilling(t, page);
      t.check(
        names[1],
        recovered.status === 'active' &&
          isPro(after.account) &&
          sameInstant(after.paidThrough, expected),
        `${paidInPortal ? '在 Portal 补缴' : '等待 Stripe 重试'}；${describe(after.account)}，Stripe 周期至 ${expected}`,
      );
    },
  },
  {
    id: 'B10',
    title: 'Expiry and repurchase (Stripe Test Clock)',
    billing: true,
    async run(t) {
      t.skip('App Store、Google Play 订阅到期前后查看套餐并再购另一周期', STORE);
      const names = [
        '已停止续订且无其他有效权益的账号，到期前打开账单页显示 Pro',
        '到期后打开账单页显示 Free',
        '从购买入口完成另一周期的订阅后恢复 Pro 并显示新服务期',
      ];
      const { page } = await signedIn(t, 'a');
      const start = await readBilling(t, page);
      const live = await liveSubscription(t, 'a');
      if (!isPro(start.account) || live.reason)
        return skipAll(
          t,
          names,
          live.reason ?? `账号 A 没有有效的官网订阅（${describe(start.account)}）`,
        );
      if (!live.clock) return skipAll(t, names, NO_CLOCK);
      // Stopping renewal is preparation for this case; B9 judges the cancellation itself.
      await t.stripe.setCancelAtPeriodEnd(live.subscription.id, true);
      await settleAccount(t, page, (value) => value.subscription?.renews === false);
      const before = await readBilling(t, page);
      t.check(
        names[0],
        isPro(before.account) && before.account.subscription?.renews === false,
        `${describe(before.account)}，续订 ${before.account.subscription?.renews}`,
      );
      const current = await t.stripe.subscription(live.subscription.id);
      await t.stripe.advanceClock(live.clock, t.stripe.periodEnd(current) + HOUR + 60);
      await settleAccount(t, page, (value) => !isPro(value) && canPurchase(value));
      const expired = await readBilling(t, page);
      t.check(
        names[1],
        expired.account.entitlement.source === 'free' && !hasLiveSubscription(expired.account),
        describe(expired.account),
      );
      if (!canPurchase(expired.account))
        return t.skip(names[2], `到期后账号不能发起新购（${describe(expired.account)}）`);
      const other = before.account.subscription.offer.interval === 'month' ? 'year' : 'month';
      const started = await beginCheckout(t, page, other);
      await payCheckoutWithCard(page, CARDS.success);
      const refused = await refusedByCheckout(page);
      if (refused) return t.skip(names[2], refused);
      await waitForPaidReturn(t, page);
      await settleAccount(t, page, isPro);
      const after = await readBilling(t, page);
      const order = await orderOf(t, page, started.orderId);
      t.check(
        names[2],
        isPro(after.account) &&
          order.status === 'paid' &&
          order.offer.interval === other &&
          sameInstant(after.paidThrough, order.serviceEndsAt) &&
          Date.parse(after.paidThrough) > Date.parse(before.paidThrough),
        `再购 ${other}；${describe(after.account)}，新服务期至 ${order.serviceEndsAt}`,
      );
    },
  },
  {
    id: 'B18',
    title: 'Stripe Alipay (monthly)',
    billing: true,
    async run(t) {
      const copy = copyOf(t);
      const names = {
        cancel: '在支付宝授权界面取消后回到 Pressay，账号保持 Free，可查看或继续未完成的购买',
        close: '直接关闭支付宝付款页后回到 Pressay，账号保持 Free，可查看或继续未完成的购买',
        failShown: '在支付宝 Sandbox 授权页选择 FAIL TEST PAYMENT，首次失败时付款页显示未完成',
        failPlan: '支付宝首次失败后 Pressay 保持原套餐',
        retry: '用同一 Checkout 重试并成功授权后显示 Pro 和本次月付服务期',
        renewInvoice: '支付宝首购的月付订阅实际续费后，新一期发票已付',
        renewMethod: 'Dashboard 显示本次续费使用支付宝',
        renewPlan: '续费后 Pressay 继续显示 Pro，截止日期更新到续费后的服务期',
        paid: '在月付 Checkout 选择支付宝并在 Sandbox 授权页完成付款，Sandbox 显示付款完成',
        paidMethod: 'Dashboard 显示该笔付款使用支付宝',
        paidPlan: '关闭付款页后回到 Pressay 查看账单，显示 Pro 和本次月付服务期',
      };
      if (!t.stripe.alipayEnabled)
        return skipAll(
          t,
          Object.values(names),
          '本环境未开放支付宝月付（PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED 不为 true）',
        );
      let { page } = await signedIn(t, 'b');
      const context = page.context();
      const before = await account(t, page);
      if (!canPurchase(before) || isPro(before))
        return skipAll(
          t,
          Object.values(names),
          `账号 B 开始时不是可购买的 Free 状态（${describe(before)}）`,
        );
      const stillFreeWithOrder = async (orderId) => {
        const view = await readBilling(t, page);
        const link = await page
          .locator('[data-billing-subscription]')
          .getByRole('link', { name: copy.continue, exact: true })
          .getAttribute('href')
          .catch(() => null);
        return {
          ok:
            view.account.entitlement.source === 'free' &&
            view.account.pendingOrderId === orderId &&
            (link ?? '').includes(orderId),
          detail: `${describe(view.account)}，待支付订单 ${view.account.pendingOrderId}，继续入口 ${link ? '有' : '无'}`,
        };
      };

      // Cancel on the authorization page, when the Sandbox page offers a way to cancel.
      const started = await beginCheckout(t, page, 'month');
      await payCheckoutWithAlipay(page);
      t.evidence('alipay-authorize.png', await page.screenshot({ fullPage: true }));
      const cancelControl = page
        .getByRole('link', { name: /cancel/iu })
        .or(page.getByRole('button', { name: /cancel/iu }))
        .first();
      if (await cancelControl.isVisible().catch(() => false)) {
        await cancelControl.click();
        await page.waitForURL((url) => !isTestPaymentUrl(url.href), { timeout: 60_000 });
        const state = await stillFreeWithOrder(started.orderId);
        t.check(names.cancel, state.ok, state.detail);
        await resumeCheckout(t, page, started.orderId);
        await payCheckoutWithAlipay(page);
      } else {
        t.skip(names.cancel, 'Stripe 的支付宝 Sandbox 授权页没有取消控件，只有授权与失败两个选项');
      }
      // Close the payment page outright and come back in a new tab of the same browser.
      await page.close();
      page = await context.newPage();
      const closed = await stillFreeWithOrder(started.orderId);
      t.check(names.close, closed.ok, closed.detail);

      // Fail the test payment, then retry the same Checkout.
      const resumedPath = await resumeCheckout(t, page, started.orderId);
      await payCheckoutWithAlipay(page);
      await failTestPayment(page);
      await page.waitForURL((url) => !isTestPaymentUrl(url.href), { timeout: 60_000 });
      await t.host.settled(page);
      let failureShown;
      if (isCheckoutUrl(page.url())) {
        failureShown = await checkoutFailureText(page);
      } else {
        const status = (
          await page
            .getByRole('status')
            .first()
            .innerText()
            .catch(() => '')
        ).trim();
        failureShown = status === copy.paymentIncomplete ? status : null;
      }
      t.evidence('alipay-failed.png', await page.screenshot({ fullPage: true }));
      t.check(
        names.failShown,
        failureShown !== null,
        failureShown ?? `失败后停在 ${page.url()}，没有未完成提示`,
      );
      const afterFail = await account(t, page);
      t.check(
        names.failPlan,
        afterFail.entitlement.source === before.entitlement.source &&
          afterFail.pendingOrderId === started.orderId,
        describe(afterFail),
      );
      const retryPath = isCheckoutUrl(page.url())
        ? new URL(page.url()).pathname
        : await resumeCheckout(t, page, started.orderId);
      await payCheckoutWithAlipay(page);
      await authorizeTestPayment(page);
      await waitForPaidReturn(t, page);
      await settleAccount(t, page, isPro);
      const retried = await readBilling(t, page);
      const firstOrder = await orderOf(t, page, started.orderId);
      t.check(
        names.retry,
        retryPath === resumedPath &&
          retryPath === started.checkoutPath &&
          isPro(retried.account) &&
          firstOrder.status === 'paid' &&
          sameInstant(retried.paidThrough, firstOrder.serviceEndsAt),
        `${retryPath === started.checkoutPath ? '同一收银台' : '另一收银台'}；${describe(retried.account)}，服务期至 ${firstOrder.serviceEndsAt}`,
      );
      const found = await t.stripe.checkoutForOrder(t.host.accounts.b, started.orderId);
      if (found) t.state.customers.b = found.customer;

      // Renewal by Alipay, then back to Free for the plain first-purchase criterion.
      const clockChecks = [
        names.renewInvoice,
        names.renewMethod,
        names.renewPlan,
        names.paid,
        names.paidMethod,
        names.paidPlan,
      ];
      const live = await liveSubscription(t, 'b');
      if (live.reason) return skipAll(t, clockChecks, live.reason);
      if (!live.clock)
        return skipAll(
          t,
          clockChecks,
          `${NO_CLOCK}。没有 Test Clock 时账号 B 无法续费，也无法在本轮回到 Free 再做一次支付宝首购`,
        );
      await t.stripe.advanceClock(live.clock, t.stripe.periodEnd(live.subscription) + HOUR + 60);
      const renewed = await t.stripe.subscription(live.subscription.id);
      const renewedEnd = iso(t.stripe.periodEnd(renewed));
      await settleAccount(
        t,
        page,
        (value) => ms(value.entitlement.paidThrough) > Date.parse(retried.paidThrough),
      );
      const cycle = (await t.stripe.invoices(live.subscription.id)).find(
        (invoice) => invoice.billing_reason === 'subscription_cycle',
      );
      await openPortal(t, page);
      t.evidence('portal-renewal-invoice.png', await page.screenshot({ fullPage: true }));
      await leavePortal(page);
      t.check(
        names.renewInvoice,
        cycle?.status === 'paid',
        `续费发票状态 ${cycle?.status ?? '无'}`,
      );
      const cycleType = cycle ? await t.stripe.invoicePaymentType(cycle.id) : null;
      t.check(
        names.renewMethod,
        cycleType === 'alipay',
        `付款方式 ${cycleType}（按 Stripe API 读取 Dashboard 所示数据）`,
      );
      const afterRenewal = await readBilling(t, page);
      t.check(
        names.renewPlan,
        isPro(afterRenewal.account) && sameInstant(afterRenewal.paidThrough, renewedEnd),
        `${describe(afterRenewal.account)}，Stripe 新周期至 ${renewedEnd}`,
      );

      if (!(await backToFree(t, 'b', page)))
        return skipAll(
          t,
          [names.paid, names.paidMethod, names.paidPlan],
          '账号 B 未能在本轮经停止续订并推进 Test Clock 回到 Free，无法再做一次支付宝首购',
        );
      const second = await beginCheckout(t, page, 'month');
      await payCheckoutWithAlipay(page);
      await authorizeTestPayment(page);
      await page.waitForURL((url) => !isTestPaymentUrl(url.href), { timeout: 60_000 });
      // The payment page is closed as soon as the Sandbox has taken the authorization.
      await page.close();
      page = await context.newPage();
      await t.host.visit(page, `/${SITE.prefix}/billing-subscription/`);
      await settleAccount(t, page, isPro);
      const paidView = await readBilling(t, page);
      const secondOrder = await orderOf(t, page, second.orderId);
      const secondCheckout = await t.stripe.checkoutForOrder(t.host.accounts.b, second.orderId);
      const session = secondCheckout ? await t.stripe.session(secondCheckout.session.id) : null;
      t.check(
        names.paid,
        session?.payment_status === 'paid' && session?.status === 'complete',
        `Checkout 会话 ${session?.status}／${session?.payment_status}`,
      );
      const invoiceId =
        typeof session?.invoice === 'string' ? session.invoice : (session?.invoice?.id ?? null);
      const paidType = invoiceId ? await t.stripe.invoicePaymentType(invoiceId) : null;
      t.check(
        names.paidMethod,
        paidType === 'alipay',
        `付款方式 ${paidType}（按 Stripe API 读取 Dashboard 所示数据）`,
      );
      t.check(
        names.paidPlan,
        isPro(paidView.account) &&
          secondOrder.status === 'paid' &&
          sameInstant(paidView.paidThrough, secondOrder.serviceEndsAt),
        `${describe(paidView.account)}，服务期至 ${secondOrder.serviceEndsAt}`,
      );
    },
  },
];
