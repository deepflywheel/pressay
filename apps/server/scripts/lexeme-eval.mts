import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { extractLexemes } from '../src/modules/dictionary/lexeme-engine.js';
import { getFullRefineRuntimes } from '../src/integrations/llm/refine-provider.js';

import { LEXEME_EVAL_CASES } from './lexeme-eval-cases.mjs';

// Evaluate providers independently so a healthy primary cannot mask a fallback regression.

const runtimes = getFullRefineRuntimes();
if (!runtimes.length) {
  console.error('词典抽取评测已中止：当前 Realm 未配置文本模型（DF_LLM_*）。');
  process.exit(2);
}

for (const [index, runtime] of runtimes.entries()) {
  const identity = runtime.identity;
  console.log(`模型：${identity?.provider ?? 'unknown'} / ${identity?.model ?? 'unknown'}`);

  const report: Record<string, unknown>[] = [];
  let falsePositives = 0;
  let hits = 0;
  let positives = 0;

  for (const item of LEXEME_EVAL_CASES) {
    const terms = await extractLexemes(
      {
        insertedText: item.baseline,
        before: { fullFieldContent: item.baseline },
        after: { fullFieldContent: item.final },
      },
      [runtime],
    );
    const got = terms.map((term) => term.word).sort();
    const want = [...item.expect].sort();
    const pass = got.join(' ') === want.join(' ');

    if (got.some((word) => !want.includes(word))) falsePositives += 1;
    if (item.expect.length > 0) {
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
    path.join(outputDir, `lexeme-eval-${index + 1}.json`),
    `${JSON.stringify({ model: identity.model, provider: identity.provider, report }, null, 2)}\n`,
    'utf8',
  );

  const recall = positives === 0 ? 1 : hits / positives;
  console.log(`召回 ${hits}/${positives}（${(recall * 100).toFixed(0)}%）  误收 ${falsePositives}`);

  // Misclassification is much more expensive than omission: the wrong words will contaminate every subsequent oral transmission, and it's easy to correct the mistakes made by the omitted users.
  if (falsePositives > 0) {
    console.error('未达标：存在误收。');
    process.exitCode = 1;
  }
  if (recall < 0.8) {
    console.error('未达标：召回低于 80%。');
    process.exitCode = 1;
  }
}
