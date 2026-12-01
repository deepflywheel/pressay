import {
  historicalDocumentPath,
  historicalPaths,
} from '../../scripts/runtime/historical-paths.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { privateInput } from '../../scripts/runtime/private-inputs.mjs';

const pathInRepo = 'ledgers/resolved-feedback.md';
const ledger = privateInput(pathInRepo);
const repository = path.resolve(import.meta.dirname, '../..');

test(
  '已解决反馈登记的编号、来源、提交与回归判据保持可追溯',
  {
    skip: !ledger && '反馈台账由内部工作区维护',
  },
  () => {
    const baseline = process.env.DF_PRESSAY_BASELINE_ROOT;
    const document = existsSync(ledger)
      ? readFileSync(ledger, 'utf8')
      : execFileSync(
          'git',
          ['show', `${historicalPaths().documentRef}:${historicalDocumentPath(pathInRepo)}`],
          {
            cwd: baseline,
            encoding: 'utf8',
          },
        );
    const headings = [...document.matchAll(/^## (pressay-rf-(\d{4}-\d{2}-\d{2})(?:-\d+)?)$/gmu)];
    if (headings.length === 0) {
      assert.equal(document.trim(), '# 已解决的用户反馈\n\n暂无真实用户反馈。');
    }

    assert.equal(new Set(headings.map((match) => match[1])).size, headings.length);

    for (const heading of headings) {
      const id = heading[1];
      const nextSection = document.indexOf('\n## ', heading.index + 1);
      const body = document.slice(heading.index, nextSection < 0 ? document.length : nextSection);
      const fields = new Map(
        [...body.matchAll(/^- ([^：\n]+)：([^\n]+)$/gmu)].map((match) => [match[1], match[2]]),
      );
      for (const name of ['来源', '诉求', '承诺', '落地', '回复', '判据', '状态']) {
        assert.ok(fields.get(name)?.trim(), `${id} 缺少 ${name}`);
      }
      assert.ok(fields.get('来源').includes(heading[2]), `${id} 首报日期与来源不一致`);
      assert.match(fields.get('状态'), /^(active|retired)。?$/u);
      const commits = [...fields.get('落地').matchAll(/`([a-f0-9]{7,40})`/gu)].map(
        (match) => match[1],
      );
      assert.ok(commits.length > 0, `${id} 没有落地提交`);
      for (const commit of commits) {
        const result = spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], {
          cwd: repository,
        });
        const prior =
          result.status !== 0 && baseline
            ? spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: baseline })
            : result;
        assert.equal(prior.status, 0, `${id} 提交 ${commit} 不存在`);
      }
      const criteria = [...body.matchAll(/^- 判据：`([^`]+\.(?:test|spec)\.ts)`/gmu)].map(
        (match) => match[1],
      );
      assert.ok(criteria.length > 0, `${id} 没有机器判据`);
      for (const criterion of criteria) {
        // The path must be within the default discovery directory of the official runner of this product.
        const prefix = historicalPaths().documentRoot;
        const source =
          prefix && criterion.startsWith(`${prefix}/`)
            ? criterion.slice(prefix.length + 1)
            : criterion;
        assert.match(source, /^apps\/(?:desktop\/(?:tests|e2e)|web\/tests|server\/tests)\//u);
        assert.ok(
          readFileSync(path.join(repository, source), 'utf8').includes(id),
          `${id} 判据没有引用登记编号`,
        );
      }
      if (fields.get('状态').startsWith('retired')) {
        for (const name of ['废止日期', '原因', '通知证据'])
          assert.ok(fields.get(name)?.trim(), `${id} 缺少 ${name}`);
      }
    }
  },
);
