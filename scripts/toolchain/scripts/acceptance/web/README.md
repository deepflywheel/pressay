# Website acceptance cases

Scripted release-acceptance cases for the Pressay website and its Stripe billing flows. They drive
real browser contexts with Playwright against the development website, and the Stripe-hosted
Checkout, Alipay Sandbox page and Customer Portal against the Stripe Sandbox. The criteria come
from the acceptance checklist of the product (localization W1, W3–W6; subscription U5; the B
series of billing); check names repeat the checklist wording.

## What it covers

| Case        | Judged by the script                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| W1          | Unprefixed privacy page in a new private session for Simplified Chinese, Taiwan Traditional Chinese and English: lands on the same page in that language, no 404 document on the way |
| W3          | Language chosen in the header menu wins on the unprefixed pricing page; "follow system" returns to the browser language                                                              |
| W4          | Unprefixed download link keeps query, values and anchor, adds only the language prefix                                                                                               |
| W5          | Email-code sign-in returns to the language home, to `next`, to the billing page that asked for sign-in, and to the desktop handoff page (ticket issued)                              |
| W6          | Unknown unprefixed path keeps its path, gets the language prefix, answers a real 404, does not fall back to the home page                                                            |
| U5          | Payment cannot start before the terms are accepted; an abandoned Checkout is resumed as the same order; the old beta-claim page says the beta ended, opens no app, grants nothing    |
| B1, B17     | Monthly and yearly Checkout: interval, currency, total, tax line, offered payment methods                                                                                            |
| B3          | Cancel at Checkout and a declined card leave the plan unchanged; Checkout reports the failure                                                                                        |
| B4, B5      | Monthly card purchase delivers Pro with the purchased period, also in a second signed-in session; switching to the Free account shows that account                                   |
| B12         | After clearing site data and signing in again: same entitlement, Portal entry works                                                                                                  |
| B9          | Cancel and resume renewal in the Portal; paid period unchanged                                                                                                                       |
| B6, B7, B10 | Renewal, failed renewal and recovery, expiry and repurchase, by advancing the Test Clock                                                                                             |
| B18         | Alipay monthly: close or cancel, fail then retry the same Checkout, renewal, plain first purchase                                                                                    |

W2 (the full routing matrix) is not here: `pnpm --filter @pressay/web run check:locale-routing`
covers it.

## Preconditions

- The development website (`http://127.0.0.1:10041`) and backend (`http://127.0.0.1:10040`) are
  running, with billing enabled and the beta switched off, as the development configuration does.
  Use `127.0.0.1`, not `localhost`: the desktop handoff page only issues a ticket on that host.
- Chromium for the workspace's Playwright version is installed (the website's browser tests use
  the same one).
- For the billing cases, the environment of the runner carries the same Stripe Sandbox variables
  as the backend: `PRESSAY_STRIPE_SECRET_KEY` (must start with `sk_test_` or `rk_test_`), and when
  set `PRESSAY_STRIPE_ENVIRONMENT` (`sandbox`), `PRESSAY_STRIPE_ACCOUNT_ID`,
  `PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED`, `PRESSAY_STRIPE_AUTOMATIC_TAX_ENABLED`. Start the
  runner through the same private-environment wrapper the backend uses. The key is never printed
  or written to the results. Without the key the billing cases are recorded as not judged; with a
  key that is not a Sandbox key the runner refuses to start.
- Webhook delivery to the backend's `POST /api/billing/stripe-webhook` (signed with the secret in
  `PRESSAY_STRIPE_WEBHOOK_SECRET`) is needed for the criteria where Stripe changes a subscription
  without the website asking: renewal and failed renewal (B6, B7, B18), expiry (B10) and Portal
  cancel or resume (B9). A first purchase does not need it, because the payment return page asks
  the backend to reconcile the order. Without webhook delivery the backend only notices those
  changes at its 15-minute reconciliation pass: run with `--settle 1000` in that case.
- Accounts: A is `dev@df.test`, B is `billing@df.test`; both must be Free with no unfinished
  store purchase when a full run starts. Their fixed development code is read from the
  `@deepflywheel/dev-account` package at run time.
- Test Clocks: the backend creates Stripe customers without a clock and only adopts an existing
  customer whose metadata names the billing account. The time-travel criteria (B6, B7, B10, the
  renewal and second purchase of B18) run only when the account's Sandbox customer was created on
  a Test Clock before the account's first order, as the checklist's preparation section asks.
  Otherwise they are recorded as not judged, with that reason.

## Running

```bash
pnpm acceptance:web -- --list
pnpm acceptance:web -- --only W1,W3,W4,W6
pnpm acceptance:web                      # everything, in checklist order
node scripts/toolchain/scripts/acceptance/web/run-web.mjs --only B1,B17 --headed
# billing cases, with the backend's development environment (Stripe Sandbox variables):
node scripts/toolchain/scripts/sops-env.mjs run pressay server dev -- \
  node scripts/toolchain/scripts/acceptance/web/run-web.mjs --only U5,B1,B17,B3,B4,B5
```

Results go to `artifacts/acceptance/web/<head>-<stamp>/` (`results.md`, `results.json`, one folder
of evidence per case). Exit code: 0 all criteria passed, 3 none failed but some were not judged,
1 a failure, 2 the run was refused or a precondition is missing.

The billing cases keep state from one case to the next (one monthly purchase serves B4 and B5;
B9, B6, B7 and B10 continue with that subscription), so run them in the listed order. A case whose
starting state is not met records its criteria as not judged instead of guessing.

`--base` and `--api` accept only local development hosts, or a hosted test environment named with
`--test-host` whose name carries a test label (for example `staging`). The routing cases can run
against such a host (add nothing: the per-language 404 check is on by default there); the billing
cases run only against the local stack.

## What stays manual

- Every App Store and Google Play part of the B cases, and B8, B13, B23, B31, B40, B41.
- Google sign-in in W5 (needs a real Google account) and the desktop side of the handoff (the
  desktop acceptance cases judge it).
- The desktop entry of U5 (the desktop app opening the browser).
- B4's cross-channel check of a Stripe purchase on the iOS and Android builds.
- B17's yearly invoice page for an account that once paid monthly by Alipay.
- Looking at the Stripe Dashboard itself: the script reads the same facts through the Stripe API.

## Stripe-hosted pages

All selectors for Checkout, the Alipay Sandbox page and the Portal live in `stripe-pages.mjs`.
They could not be taken from source and are marked `UNVERIFIED`; correct them there after the
first real run.
