import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { extractLexemes } from '../src/modules/dictionary/lexeme-engine.js';
import {
  getRefineRuntimeIdentity,
  isRefineProviderConfigured,
} from '../src/integrations/llm/refine-provider.js';

import { LEXEME_EVAL_CASES } from './lexeme-eval-cases.mjs';

/**
 * Dictionary extraction true model evaluation.
 *
 * After moving to the model, the same input no longer guarantees the same output. Therefore, this test case is the only one for this feature.
 * Quality baseline, and a real model must be used—mocking the model does not prove anything.
 *
 * It doesn't automatically pass the acceptance test (requires network, credentials, and money). When changing the prompt or model, it must be run manually.
 * When identifying regressions, prioritize modifying the structure (order of criteria, minimum pairs) rather than changing the wording.
 */

if (!isRefineProviderConfigured()) {
  console.error('词典抽取评测已中止：当前 Realm 未配置文本模型（DF_LLM_*）。');
  process.exit(2);
}

const identity = getRefineRuntimeIdentity();
console.log(`模型：${identity?.provider ?? 'unknown'} / ${identity?.model ?? 'unknown'}`);

const report: Record<string, unknown>[] = [];
let falsePositives = 0;
let hits = 0;
let positives = 0;

for (const item of LEXEME_EVAL_CASES) {
  const terms = await extractLexemes({ baseline: item.baseline, final: item.final });
  const got = terms.map((term) => term.word).sort();
  const want = [...item.expect].sort();
  const pass = got.join(' ') === want.join(' ');

  if (item.expect.length === 0) {
    if (got.length > 0) falsePositives += 1;
  } else {
    positives += 1;
    if (pass) hits += 1;
  }

  report.push({ name: item.name, want, got, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${item.name}`);
  if (!pass) console.log(`     期望 ${JSON.stringify(want)}  实得 ${JSON.stringify(got)}`);
}

const outputDir = path.resolve('../../artifacts/commands/eval');
mkdirSync(outputDir, { recursive: true });
writeFileSync(
  path.join(outputDir, 'lexeme-eval.json'),
  `${JSON.stringify({ model: identity, report }, null, 2)}\n`,
  'utf8',
);

const recall = positives === 0 ? 1 : hits / positives;
console.log(`召回 ${hits}/${positives}（${(recall * 100).toFixed(0)}%）  误收 ${falsePositives}`);

// Misclassification is much more expensive than omission: the wrong words will contaminate every subsequent oral transmission, and it's easy to correct the mistakes made by the omitted users.
if (falsePositives > 0) {
  console.error('未达标：存在误收。');
  process.exit(1);
}
if (recall < 0.8) {
  console.error('未达标：召回低于 80%。');
  process.exit(1);
}
