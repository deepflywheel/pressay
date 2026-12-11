#!/usr/bin/env node
/**
 * Runs the scripted website acceptance cases: language routing and sign-in return in real browser
 * contexts, and the website and Stripe Sandbox parts of the billing checklist.
 *
 *   node scripts/toolchain/scripts/acceptance/web/run-web.mjs [options]
 *
 *   --base <url>        website under test (default the development site http://127.0.0.1:10041)
 *   --api <url>         backend the website talks to (default http://127.0.0.1:10040)
 *   --test-host <name>  hosted test environment that --base or --api may point at (repeatable or
 *                       comma-separated); its name must carry a test label such as staging
 *   --only W1,B4        run only these cases (default: all, in checklist order)
 *   --skip B18          leave these cases out of a full run
 *   --server            also judge what only the deployed server layer provides (per-language 404
 *                       pages); on by default for a non-local --base, --no-server turns it off
 *   --settle <seconds>  how long to wait for the backend to reflect a Stripe change (default 180)
 *   --headed            show the browser
 *   --out <dir>         results directory
 *   --list              print the case identifiers and exit
 *
 * The development website and backend must already be running. The billing cases need the
 * project's Stripe Sandbox variables in the environment (see README.md); the key is only read,
 * never printed. The runner refuses to start when an address is not a development or named test
 * host, or when the Stripe key is not a test key. Exit code: 0 all criteria passed, 3 none failed
 * but some were not judged, 1 a failure, 2 the run was refused or its preconditions are missing.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createChecks, runCases, selectCases, writeResults } from '../report.mjs';
import { CASES as BILLING_CASES } from './cases-billing.mjs';
import { CASES as ROUTING_CASES } from './cases-routing.mjs';
import {
  assertSafeAddress,
  createStripeClient,
  createWebHost,
  hostKind,
  loadWorkspace,
  stripeRefusal,
} from './web-host.mjs';

const CASES = [...ROUTING_CASES, ...BILLING_CASES];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

const { values } = parseArgs({
  // `pnpm run acceptance:web -- --only W1` passes the separator through.
  args: process.argv.slice(2).filter((argument) => argument !== '--'),
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:10041' },
    api: { type: 'string', default: 'http://127.0.0.1:10040' },
    'test-host': { type: 'string', multiple: true },
    only: { type: 'string' },
    skip: { type: 'string' },
    server: { type: 'boolean' },
    'no-server': { type: 'boolean' },
    settle: { type: 'string', default: '180' },
    headed: { type: 'boolean', default: false },
    out: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});
if (values.list) {
  for (const item of CASES) console.log(`${item.id}\t${item.title}`);
  process.exit(0);
}

const refuse = (message) => {
  console.error(message);
  process.exit(2);
};

const testHosts = (values['test-host'] ?? []).flatMap((entry) =>
  entry
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean),
);
try {
  assertSafeAddress('--base', values.base, testHosts);
  assertSafeAddress('--api', values.api, testHosts);
} catch (error) {
  refuse(error.message);
}
const settleSeconds = Number(values.settle);
if (!Number.isFinite(settleSeconds) || settleSeconds <= 0)
  refuse('--settle takes a positive number of seconds');

const selected = selectCases(CASES, { only: values.only, skip: values.skip, platform: 'web' });
const wantsBilling = selected.some((item) => item.billing);

// A key that is present but not a Sandbox key stops the whole run; a missing key only leaves the
// billing cases unjudged, so the routing cases can still run on a machine without Stripe access.
const refusal = wantsBilling ? stripeRefusal(process.env) : null;
if (refusal && process.env.PRESSAY_STRIPE_SECRET_KEY)
  refuse(`Refusing to run the billing cases: ${refusal}.`);
// Stripe-hosted pages return to the website the backend is configured with, which is only ever a
// loopback address outside production; billing against a hosted test environment is not supported.
const billingBlocked = !wantsBilling
  ? null
  : refusal
    ? 'Stripe Sandbox 未就绪：环境变量 PRESSAY_STRIPE_SECRET_KEY 未设置'
    : hostKind(values.base) !== 'local' || hostKind(values.api) !== 'local'
      ? 'Billing 用例只对本机开发站与本机后端执行，当前 --base 或 --api 不是本机地址'
      : null;

const workspace = await loadWorkspace(root);
const local = hostKind(values.base) === 'local';
const host = createWebHost({
  base: values.base,
  api: values.api,
  headed: values.headed,
  serverLayer: values['no-server'] ? false : (values.server ?? !local),
  settleSeconds,
  workspace,
});
if (!(await host.websiteReady())) refuse(`The website at ${host.origin} does not answer.`);
if (!(await host.backendReady()))
  refuse(`The backend at ${host.apiOrigin} does not answer /readyz.`);

let stripe = null;
if (wantsBilling && !billingBlocked) {
  try {
    stripe = await createStripeClient(root, process.env);
  } catch (error) {
    refuse(`Refusing to run the billing cases: ${error.message}.`);
  }
}

const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
const stamp = new Date().toISOString().replace(/[-:]/gu, '').slice(0, 15);
const out = path.resolve(
  values.out ?? path.join(root, 'artifacts/acceptance/web', `${head}-${stamp}`),
);
mkdirSync(out, { recursive: true });

/** What the billing cases carry from one case to the next within a run. */
const state = { sessions: { a: null, b: null }, customers: {}, purchase: null, checkouts: null };

const results = await runCases({
  // A billing case that may not run is recorded as one unjudged entry, never dropped.
  cases: selected.map((item) =>
    item.billing && billingBlocked
      ? { ...item, run: async (t) => t.skip('整条用例的官网与 Stripe 判据', billingBlocked) }
      : item,
  ),
  out,
  makeContext: (directory) => ({
    ...createChecks(directory),
    host,
    workspace,
    stripe,
    state,
  }),
  afterCase: () => host.closeContexts(),
});
await host.close();
process.exit(
  writeResults({
    out,
    title: `官网验收脚本结果（${head}）`,
    notes: [
      `官网 ${host.origin}，后端 ${host.apiOrigin}；Stripe 仅 Sandbox。`,
      '「未判」的判据不计为通过；App Store 与 Google Play 部分不由本脚本判定。',
    ],
    summary: {
      platform: 'web',
      base: host.origin,
      api: host.apiOrigin,
      head,
      serverLayer: host.serverLayer,
      stripe: stripe ? 'sandbox' : 'not-used',
      startedAt: stamp,
    },
    results,
  }),
);
